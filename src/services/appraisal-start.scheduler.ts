import cron, { ScheduledTask } from 'node-cron';
import Appraisal from '../models/Appraisal';
import AppraisalPeriod from '../models/AppraisalPeriod';
import { sendInitiationEmail } from '../controllers/appraisal.controller';

let task: ScheduledTask | null = null;
let isRunning = false;

/**
 * Opens 'scheduled' appraisals once their period's start date arrives, then emails the employee.
 * Reads the period's current startDate, so moving a period's start is respected.
 */
export async function startScheduledAppraisals(): Promise<number> {
  const startedPeriods = await AppraisalPeriod.find({ startDate: { $lte: new Date() } }).distinct('name');
  if (startedPeriods.length === 0) return 0;

  let started = 0;
  // Claim one at a time: the atomic update means a restart or second instance cannot email twice.
  for (;;) {
    const appraisal = await Appraisal.findOneAndUpdate(
      { status: 'scheduled', period: { $in: startedPeriods } },
      {
        status: 'in_progress',
        $push: { history: { action: 'initiated', timestamp: new Date(), comment: 'Appraisal started with period' } },
      },
      { new: true }
    );
    if (!appraisal) break;
    started++;
    await sendInitiationEmail(appraisal).catch((err) => console.error('[AppraisalStart] Email failed:', err));
  }
  return started;
}

async function tick() {
  if (isRunning) return;
  isRunning = true;
  try {
    const started = await startScheduledAppraisals();
    if (started > 0) console.log(`[AppraisalStart] Started ${started} scheduled appraisal(s).`);
  } catch (error) {
    console.error('[AppraisalStart] Run failed:', error);
  } finally {
    isRunning = false;
  }
}

export function startAppraisalStartScheduler() {
  if (task) return task;
  task = cron.schedule('*/5 * * * *', tick);
  void tick(); // catch up on anything that became due while the server was down
  console.log('Appraisal start scheduler started.');
  return task;
}
