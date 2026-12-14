// Self-check for buildWeeklyAttendanceBreakdown. Run: npx ts-node scripts/check-weekly-attendance.ts
import assert from 'assert';
import { buildWeeklyAttendanceBreakdown } from '../src/utils/attendance-metrics';

const rec = (dateKey: string) => ({ dateKey, checkInAt: `${dateKey}T07:30:00Z`, checkInStatus: 'on-time' as const });

// Wed 2026-01-07 .. Fri 2026-01-16: partial week (Wed–Fri) then a full week with Mon excused.
const weeks = buildWeeklyAttendanceBreakdown(
  [rec('2026-01-07'), rec('2026-01-07'), rec('2026-01-10' /* Sat, ignored */), rec('2026-01-12' /* excused */),
   rec('2026-01-13'), rec('2026-01-14'), rec('2026-01-15'), rec('2026-01-16')],
  new Date('2026-01-07T00:00:00Z'),
  new Date('2026-01-16T00:00:00Z'),
  new Set(['2026-01-12'])
);

assert.deepStrictEqual(weeks, [
  { weekStart: '2026-01-05', availableDays: 3, presentDays: 1 },
  { weekStart: '2026-01-12', availableDays: 4, presentDays: 4 },
]);

// Rate rule mirrored from hr-app-work/lib/attendance-score.ts, N = 3.
const n = 3;
let expected = 0, credited = 0;
for (const w of weeks) { const e = Math.min(n, w.availableDays); expected += e; credited += Math.min(w.presentDays, e); }
assert.strictEqual(credited / expected, 4 / 6);
console.log('ok');
