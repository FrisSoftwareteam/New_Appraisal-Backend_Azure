import { Request, Response } from 'express';
import Appraisal from '../models/Appraisal';
import AppraisalFlow from '../models/AppraisalFlow';
import User from '../models/User';
import { AuthRequest } from '../middleware/auth.middleware';
import { createAuditLog } from './audit.controller';
import { notifyAppraisalStepAssigned } from '../services/email.service';

// Get assignments for an appraisal
export const getAssignments = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    
    const appraisal = await Appraisal.findById(id)
      .populate('workflow')
      .populate('stepAssignments.assignedUser', 'firstName lastName email role avatar');
      
    if (!appraisal) {
      return res.status(404).json({ message: 'Appraisal not found' });
    }

    // If stepAssignments is empty (legacy or new), try to resolve them
    if (!appraisal.stepAssignments || appraisal.stepAssignments.length === 0) {
       // This logic might be better placed in a service or shared helper
       // For now, we return what we have, or maybe trigger a resolution
    }

    res.status(200).json(appraisal.stepAssignments);
  } catch (error) {
    console.error('Error fetching assignments:', error);
    res.status(500).json({ message: 'Error fetching assignments' });
  }
};

// Update assignments for an appraisal
export const updateAssignments = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { assignments } = req.body; // Array of { stepId, assignedUserId }

    const appraisal = await Appraisal.findById(id).populate('workflow');
    if (!appraisal) {
      return res.status(404).json({ message: 'Appraisal not found' });
    }
    const steps: any[] = (appraisal.workflow as any)?.steps || [];
    const stepIndexOf = (stepId: string) => steps.findIndex((s: any) => (s._id || s.id).toString() === stepId);
    // Smallest index of a step that was already submitted (or awaiting employee acceptance) and got a new assignee
    let rewindTo = -1;

    // Validate permissions (HR or Admin)
    if (req.user?.role !== 'super_admin' && req.user?.role !== 'hr_admin') {
      return res.status(403).json({ message: 'Not authorized to update assignments' });
    }

    // Update assignments
    // We iterate through the provided assignments and update the matching step in the appraisal
    assignments.forEach((update: { stepId: string, assignedUserId: string }) => {
      const existingAssignmentIndex = appraisal.stepAssignments.findIndex(
        sa => sa.stepId === update.stepId
      );

      if (existingAssignmentIndex >= 0) {
        const existing = appraisal.stepAssignments[existingAssignmentIndex];
        const idx = stepIndexOf(update.stepId);
        const changed = existing.assignedUser?.toString() !== update.assignedUserId?.toString();
        const submitted = existing.status === 'completed' ||
          (appraisal.status === 'pending_employee_review' && idx === appraisal.currentStep);
        if (changed && submitted && idx >= 0 && (rewindTo < 0 || idx < rewindTo)) rewindTo = idx;
        existing.assignedUser = update.assignedUserId as any;
      } else {
        // Should not happen if initialized correctly, but handle anyway
        appraisal.stepAssignments.push({
          stepId: update.stepId,
          assignedUser: update.assignedUserId as any,
          status: 'pending'
        });
      }
    });

    const rewound = rewindTo >= 0 && appraisal.status !== 'completed';
    if (rewound) {
      appraisal.currentStep = rewindTo;
      appraisal.status = 'in_progress';
      appraisal.stepAssignments.forEach(sa => {
        const idx = stepIndexOf(sa.stepId);
        if (idx === rewindTo) sa.status = 'in_progress';
        else if (idx > rewindTo) sa.status = 'pending';
      });
      appraisal.history.push({
        action: 'reassigned',
        actor: req.user?._id!,
        timestamp: new Date(),
        comment: `Step ${steps[rewindTo].name} reassigned; workflow rewound`
      });
    }

    await appraisal.save();

    if (rewound) {
      const step = steps[rewindTo];
      const stepId = (step._id || step.id).toString();
      const assignment = appraisal.stepAssignments.find(sa => sa.stepId === stepId);
      await createAuditLog(
        req.user?._id?.toString()!,
        'reassign_step',
        'appraisal',
        appraisal._id.toString(),
        `Step ${step.name} reassigned after submission; workflow rewound`,
        undefined,
        { stepId, assignedUser: assignment?.assignedUser?.toString() }
      );
      if (assignment?.assignedUser) {
        const assignee = await User.findById(assignment.assignedUser).select('email firstName lastName').lean();
        const emp = await User.findById(appraisal.employee).select('firstName lastName').lean();
        if (assignee?.email && emp) {
          notifyAppraisalStepAssigned(
            assignee.email, `${assignee.firstName} ${assignee.lastName}`,
            `${emp.firstName} ${emp.lastName}`, step.name, appraisal.period,
          ).catch(() => {});
        }
      }
    }
    
    // Return updated assignments with population
    const updatedAppraisal = await Appraisal.findById(id)
      .populate('stepAssignments.assignedUser', 'firstName lastName email role avatar');

    res.status(200).json(updatedAppraisal?.stepAssignments);
  } catch (error) {
    console.error('Error updating assignments:', error);
    res.status(500).json({ message: 'Error updating assignments' });
  }
};
