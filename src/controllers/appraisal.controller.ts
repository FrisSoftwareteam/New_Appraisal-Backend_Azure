import { Request, Response } from 'express';
import Appraisal from '../models/Appraisal';
import AppraisalDraft from '../models/AppraisalDraft';
import AppraisalTemplate from '../models/AppraisalTemplate';
import AppraisalFlow from '../models/AppraisalFlow';
import AppraisalPeriod from '../models/AppraisalPeriod';
import User from '../models/User';
import PeriodStaffAssignment from '../models/PeriodStaffAssignment';
import { AuthRequest } from '../middleware/auth.middleware';
import { createAuditLog } from './audit.controller';
import {
  notifyAppraisalInitiated,
  notifyAppraisalPendingAcceptance,
  notifyAppraisalStepAssigned,
  notifyAppraisalRejected,
  notifyAppraisalCompleted,
} from '../services/email.service';

// Tell the employee their appraisal has started. Shared by initiation and the period-start scheduler.
export async function sendInitiationEmail(appraisal: any) {
  const emp: any = await User.findById(appraisal.employee).select('email firstName lastName').lean();
  if (!emp?.email) return;
  const flow: any = await AppraisalFlow.findById(appraisal.workflow).select('steps').lean();
  const firstStepName = flow?.steps?.[0]?.name || 'Self Assessment';
  await notifyAppraisalInitiated(emp.email, `${emp.firstName} ${emp.lastName}`, appraisal.period, firstStepName);
}

const NOT_STARTED_MESSAGE = 'This appraisal has not started yet. It opens when its period begins.';

// Initiate an appraisal for an employee
export const initiateAppraisal = async (req: AuthRequest, res: Response) => {
  try {
    const { employeeId, templateId, workflowId, period, assignments } = req.body;

    // Verify existence
    const employee = await User.findById(employeeId);
    const template = await AppraisalTemplate.findById(templateId);
    const appraisalFlow = await AppraisalFlow.findById(workflowId);

    if (!employee || !template || !appraisalFlow) {
      return res.status(404).json({ message: 'Employee, Template, or Workflow not found' });
    }

    // Check if appraisal already exists for this period
    const existingAppraisal = await Appraisal.findOne({
      employee: employeeId,
      period,
      status: { $ne: 'completed' }
    });

    if (existingAppraisal) {
      return res.status(400).json({ message: 'Active appraisal already exists for this period' });
    }

    // Resolve step assignments
    const stepAssignments = appraisalFlow.steps.map((step: any) => {
      const stepId = step._id || step.id;
      
      // Check if there's a manual assignment from the wizard
      const manualAssignment = assignments?.find((a: any) => a.stepId === stepId.toString());
      
      let assignedUser = null;
      if (manualAssignment && manualAssignment.assignedUserId !== 'auto') {
        // Use manual assignment from wizard
        assignedUser = manualAssignment.assignedUserId;
      } else {
        // Auto-assign based on role
        if (step.assignedRole === 'employee') {
          assignedUser = employee._id;
        } else if (step.assignedRole === 'supervisor') {
          assignedUser = employee.supervisor;
        }
      }
      
      return {
        stepId: stepId.toString(),
        assignedUser: assignedUser,
        status: 'pending'
      };
    });

    // If the period has not begun, hold the appraisal until it does (see appraisal-start.scheduler).
    const periodDoc = await AppraisalPeriod.findOne({ name: period });
    const isScheduled = !!periodDoc && periodDoc.startDate > new Date();

    const appraisal = new Appraisal({
      employee: employeeId,
      template: templateId,
      workflow: workflowId,
      period,
      status: isScheduled ? 'scheduled' : 'in_progress',
      currentStep: 0,
      stepAssignments,
      reviews: [],
      history: [{
        action: isScheduled ? 'scheduled' : 'initiated',
        actor: req.user?._id,
        comment: isScheduled
          ? `Scheduled to start with period on ${periodDoc!.startDate.toISOString().slice(0, 10)}`
          : 'Appraisal cycle initiated'
      }]
    });

    await appraisal.save();
    
    // Update PeriodStaffAssignment to mark as initialized
    if (periodDoc) {
      await PeriodStaffAssignment.updateOne(
        { 
          employee: employeeId,
          period: periodDoc._id
        },
        { 
          isInitialized: true,
          workflow: workflowId,
          template: templateId
        }
      );
    }
    
    // Audit Log
    await createAuditLog(
      req.user?._id?.toString()!,
      'create',
      'appraisal',
      appraisal._id.toString(),
      `Initiated appraisal for ${(employee as any).firstName} ${(employee as any).lastName} - ${period}`,
      undefined,
      { templateId, workflowId, period }
    );

    if (!isScheduled) {
      sendInitiationEmail(appraisal).catch(() => {});
    }
    
    res.status(201).json(appraisal);
  } catch (error) {
    console.error('Error initiating appraisal:', error);
    res.status(500).json({ message: 'Error initiating appraisal', error });
  }
};

// Submit Review (Generic for any step)
export const submitReview = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { stepId, responses, overallScore, comments } = req.body;

    const appraisal = await Appraisal.findById(id).populate('workflow');
    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });
    if (appraisal.status === 'scheduled') return res.status(400).json({ message: NOT_STARTED_MESSAGE });

    // Check if appraisal is completed and user is admin/committee
    if (appraisal.status === 'completed') {
      const isAdminOrCommittee = ['hr_admin', 'appraisal_committee', 'super_admin'].includes(req.user?.role || '');
      
      if (isAdminOrCommittee) {
        return res.status(400).json({ 
          message: 'This appraisal is completed. Please use the admin edit endpoint to modify it.',
          hint: `PUT /api/appraisals/${id}/admin-edit`,
          useAdminEdit: true
        });
      } else {
        return res.status(400).json({ 
          message: 'This appraisal is already completed and cannot be modified.' 
        });
      }
    }

    // Find the step in the workflow to verify rank/order
    const workflow: any = appraisal.workflow;
    const currentStepConfig = workflow.steps.find((s: any) => (s._id || s.id).toString() === stepId);
    
    if (!currentStepConfig) {
      return res.status(400).json({ message: 'Invalid step ID' });
    }

    // Verify it's the current step (optional, but good for enforcement)
    // For now, we allow submitting if it's the assigned user
    
    // Check assignment
    const assignment = appraisal.stepAssignments.find(sa => sa.stepId === stepId);
    if (!assignment) {
      return res.status(400).json({ message: 'Step assignment not found' });
    }

    // Verify user is the assigned user (or admin)
    if (assignment.assignedUser?.toString() !== req.user?._id?.toString() && req.user?.role !== 'super_admin') {
       return res.status(403).json({ message: 'You are not assigned to this step' });
    }

    // Update or add review
    const reviewIndex = appraisal.reviews.findIndex(r => r.stepId === stepId);
    const reviewData = {
      stepId,
      reviewerId: req.user?._id,
      reviewerRole: req.user?.role,
      responses,
      overallScore,
      comments,
      submittedAt: new Date(),
      status: 'completed'
    };

    if (reviewIndex >= 0) {
      appraisal.reviews[reviewIndex] = reviewData as any;
    } else {
      appraisal.reviews.push(reviewData as any);
    }

    // Update assignment status
    assignment.status = 'completed';

    // Check if we should move to next step
    // If this was the current step, increment
    // Logic: Find rank of current step, find next rank
    const currentRank = currentStepConfig.rank;
    const nextStep = workflow.steps.find((s: any) => s.rank > currentRank); // Simplified: assumes sorted ranks

    const isReviewerEmployee = req.user?._id?.toString() === appraisal.employee.toString();
    
    // If the reviewer was NOT the employee, we must pause for Employee Acceptance
    // This applies to EVERY step done by someone else (Manager, HR, etc.)
    if (!isReviewerEmployee) {
      // Pause for Employee Acceptance
      appraisal.status = 'pending_employee_review';
      
      appraisal.history.push({
        action: 'pending_acceptance',
        actor: req.user?._id!,
        timestamp: new Date(),
        comment: 'Appraisal paused for Employee Acceptance'
      });
      
      // We do NOT increment currentStep here. 
      // It will be incremented when the employee accepts.
    } else {
      // Employee submitted their own step, proceed to next
      if (nextStep) {
        appraisal.currentStep = appraisal.currentStep + 1;
        appraisal.status = 'in_progress';
        
        // Update next step status to in_progress
        const nextStepId = nextStep._id || nextStep.id;
        const nextAssignment = appraisal.stepAssignments.find(sa => sa.stepId === nextStepId.toString());
        if (nextAssignment) {
          nextAssignment.status = 'in_progress';
        }
      }
      // If no next step, keep status as 'in_progress' - waiting for next reviewer
      // Appraisal should only complete via acceptAppraisal after employee accepts final step
    }

    appraisal.history.push({
      action: 'review_submitted',
      actor: req.user?._id!,
      timestamp: new Date(),
      comment: `Review submitted for step: ${currentStepConfig.name}`
    });

    // Clear any previous rejection reason
    appraisal.rejectionReason = undefined;

    await appraisal.save();
    await AppraisalDraft.deleteOne({ appraisal: appraisal._id, stepId, user: req.user?._id });

    // Audit Log
    await createAuditLog(
      req.user?._id?.toString()!,
      'submit_review',
      'appraisal',
      appraisal._id.toString(),
      `Review submitted for step: ${currentStepConfig.name} by ${req.user?.role}`,
      undefined,
      { stepId, overallScore }
    );

    // Email notifications (fire-and-forget)
    const reviewerName = `${req.user?.firstName} ${req.user?.lastName}`;
    if (!isReviewerEmployee) {
      const emp = await User.findById(appraisal.employee).select('email firstName lastName').lean();
      if (emp?.email) {
        notifyAppraisalPendingAcceptance(emp.email, `${emp.firstName} ${emp.lastName}`, reviewerName, currentStepConfig.name).catch(() => {});
      }
    } else if (nextStep) {
      const nextStepId = nextStep._id || nextStep.id;
      const nextAssignment = appraisal.stepAssignments.find(sa => sa.stepId === nextStepId.toString());
      if (nextAssignment?.assignedUser) {
        const assignee = await User.findById(nextAssignment.assignedUser).select('email firstName lastName').lean();
        const emp = await User.findById(appraisal.employee).select('firstName lastName').lean();
        if (assignee?.email && emp) {
          notifyAppraisalStepAssigned(
            assignee.email, `${assignee.firstName} ${assignee.lastName}`,
            `${emp.firstName} ${emp.lastName}`, nextStep.name, appraisal.period,
          ).catch(() => {});
        }
      }
    }

    res.json(appraisal);
  } catch (error) {
    console.error('Error submitting review:', error);
    res.status(500).json({ message: 'Error submitting review', error });
  }
};

// Get the caller's own unfinished review for a step (null if none)
export const getDraft = async (req: AuthRequest, res: Response) => {
  try {
    const draft = await AppraisalDraft.findOne({
      appraisal: req.params.id,
      stepId: String(req.query.stepId || ''),
      user: req.user?._id,
    }).lean();
    res.json(draft);
  } catch (error) {
    console.error('Error fetching draft:', error);
    res.status(500).json({ message: 'Error fetching draft' });
  }
};

// Save an unfinished review without submitting it. Same access checks as submitReview.
export const saveDraft = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { stepId, responses, comments } = req.body;

    if (!stepId || !Array.isArray(responses)) {
      return res.status(400).json({ message: 'stepId and responses are required' });
    }

    const appraisal = await Appraisal.findById(id).populate('workflow');
    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });

    if (appraisal.status === 'completed') {
      return res.status(400).json({ message: 'This appraisal is already completed.' });
    }
    if (appraisal.status === 'scheduled') return res.status(400).json({ message: NOT_STARTED_MESSAGE });

    const workflow: any = appraisal.workflow;
    if (!workflow.steps.some((s: any) => (s._id || s.id).toString() === stepId)) {
      return res.status(400).json({ message: 'Invalid step ID' });
    }

    const assignment = appraisal.stepAssignments.find(sa => sa.stepId === stepId);
    if (!assignment) {
      return res.status(400).json({ message: 'Step assignment not found' });
    }
    if (assignment.assignedUser?.toString() !== req.user?._id?.toString() && req.user?.role !== 'super_admin') {
      return res.status(403).json({ message: 'You are not assigned to this step' });
    }

    const draft = await AppraisalDraft.findOneAndUpdate(
      { appraisal: appraisal._id, stepId, user: req.user?._id },
      { responses, comments },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    res.json(draft);
  } catch (error) {
    console.error('Error saving draft:', error);
    res.status(500).json({ message: 'Error saving draft' });
  }
};

// Reject Appraisal (Request Changes)
export const rejectAppraisal = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const appraisal = await Appraisal.findById(id).populate('workflow');
    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });

    if (appraisal.status === 'pending_employee_review') {
      // Employee rejected the manager's review
      // Move back to the previous step (which is currentStep, since we didn't increment)
      // We need to reset the status of the current step assignment to 'in_progress' or 'pending'
      // so the manager can edit it.
      
      appraisal.status = 'in_progress';
      
      const workflow: any = appraisal.workflow;
      const currentStepConfig = workflow.steps[appraisal.currentStep];
      const currentStepId = currentStepConfig._id || currentStepConfig.id;
      
      const assignment = appraisal.stepAssignments.find(sa => sa.stepId === currentStepId.toString());
      if (assignment) {
        assignment.status = 'in_progress'; // Re-open for manager
      }
      
      // Also maybe clear the review? Or keep it as history?
      // For now, we keep it, but the manager will overwrite it on next submit.
      
      appraisal.history.push({
        action: 'rejected_by_employee',
        actor: req.user?._id!,
        timestamp: new Date(),
        comment: `Employee rejected review: ${reason}`
      });
      
      appraisal.rejectionReason = reason;

    } else {
      // Standard rejection (e.g. Manager rejects Employee self-appraisal, or HR rejects Manager)
      // Logic to move back a step
      if (appraisal.currentStep > 0) {
         appraisal.currentStep = appraisal.currentStep - 1;
         
         // Reset previous step assignment
         const workflow: any = appraisal.workflow;
         const prevStepConfig = workflow.steps[appraisal.currentStep];
         const prevStepId = prevStepConfig._id || prevStepConfig.id;
         
         const assignment = appraisal.stepAssignments.find(sa => sa.stepId === prevStepId.toString());
         if (assignment) {
           assignment.status = 'in_progress';
         }
      }
      
      appraisal.history.push({
        action: 'rejected',
        actor: req.user?._id!,
        timestamp: new Date(),
        comment: `Appraisal returned: ${reason}`
      });
    }

    // Audit Log
    await createAuditLog(
      req.user?._id?.toString()!,
      'appraisal_rejected',
      'appraisal',
      appraisal._id.toString(),
      `Appraisal rejected/returned by ${req.user?.role}: ${reason}`
    );

    await appraisal.save();

    // Email notification — notify the person who needs to revise
    const rejectorRole = req.user?.role?.replace(/_/g, ' ') || 'Reviewer';
    const emp = await User.findById(appraisal.employee).select('email firstName lastName').lean();
    const empName = emp ? `${emp.firstName} ${emp.lastName}` : 'Employee';

    if (appraisal.status === 'in_progress') {
      const workflow: any = appraisal.workflow;
      const stepConfig = workflow.steps[appraisal.currentStep];
      const stepId = stepConfig?._id || stepConfig?.id;
      const assignment = appraisal.stepAssignments.find(sa => sa.stepId === stepId?.toString());
      if (assignment?.assignedUser) {
        const assignee = await User.findById(assignment.assignedUser).select('email firstName lastName').lean();
        if (assignee?.email) {
          notifyAppraisalRejected(assignee.email, `${assignee.firstName} ${assignee.lastName}`, empName, rejectorRole, reason).catch(() => {});
        }
      }
    }

    res.json(appraisal);
  } catch (error) {
    res.status(500).json({ message: 'Error rejecting appraisal', error });
  }
};

// Accept Appraisal (Final Sign-off or Intermediate Acceptance)
export const acceptAppraisal = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    const appraisal = await Appraisal.findById(id).populate('workflow');
    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });

    // Verify user is the employee
    if (req.user?._id?.toString() !== appraisal.employee.toString() && req.user?.role !== 'super_admin') {
      return res.status(403).json({ message: 'Only the employee can accept the appraisal' });
    }
    if (appraisal.status === 'scheduled') return res.status(400).json({ message: NOT_STARTED_MESSAGE });

    if (appraisal.status === 'pending_employee_review') {
      const workflow: any = appraisal.workflow;
      const nextStepIndex = appraisal.currentStep + 1;

      // Check if this was the final step
      if (nextStepIndex >= workflow.steps.length) {
        // Workflow Complete
        appraisal.status = 'completed';
        appraisal.currentStep = nextStepIndex;

        appraisal.history.push({
          action: 'accepted_final',
          actor: req.user?._id!,
          timestamp: new Date(),
          comment: 'Appraisal review accepted and process finalized'
        });

        // Audit Log
        await createAuditLog(
          req.user?._id?.toString()!,
          'appraisal_completed',
          'appraisal',
          appraisal._id.toString(),
          'Appraisal finalized and accepted by employee'
        );
      } else {
        // Intermediate acceptance: Move to next step
        appraisal.status = 'in_progress';
        appraisal.currentStep = nextStepIndex;
        
        // Update next step status
        if (workflow && workflow.steps[nextStepIndex]) {
           const nextStep = workflow.steps[nextStepIndex];
           const nextStepId = nextStep._id || nextStep.id;
           const nextAssignment = appraisal.stepAssignments.find(sa => sa.stepId === nextStepId.toString());
           if (nextAssignment) {
             nextAssignment.status = 'in_progress';
           }
        }
  
        appraisal.history.push({
          action: 'accepted_intermediate',
          actor: req.user?._id!,
          timestamp: new Date(),
          comment: 'Employee accepted the appraisal review'
        });
  
        // Audit Log
        await createAuditLog(
          req.user?._id?.toString()!,
          'appraisal_accepted_intermediate',
          'appraisal',
          appraisal._id.toString(),
          'Employee accepted intermediate review',
          undefined,
          { currentStep: appraisal.currentStep }
        );
      }

    } else {
      // Final acceptance (Direct, if not via pending_employee_review)
      appraisal.status = 'completed';
      
      appraisal.history.push({
        action: 'accepted_final',
        actor: req.user?._id!,
        timestamp: new Date(),
        comment: 'Appraisal accepted/finalized'
      });

      // Audit Log
      await createAuditLog(
        req.user?._id?.toString()!,
        'appraisal_completed',
        'appraisal',
        appraisal._id.toString(),
        'Appraisal finalized and accepted by employee'
      );
    }

    await appraisal.save();

    // Email notifications (fire-and-forget)
    const emp = await User.findById(appraisal.employee).select('email firstName lastName').lean();
    const empName = emp ? `${emp.firstName} ${emp.lastName}` : 'Employee';

    if (appraisal.status === 'completed' && emp?.email) {
      notifyAppraisalCompleted(emp.email, empName, appraisal.period).catch(() => {});
    } else if (appraisal.status === 'in_progress') {
      const workflow: any = appraisal.workflow;
      const nextStepConfig = workflow.steps[appraisal.currentStep];
      if (nextStepConfig) {
        const nextStepId = nextStepConfig._id || nextStepConfig.id;
        const nextAssignment = appraisal.stepAssignments.find(sa => sa.stepId === nextStepId.toString());
        if (nextAssignment?.assignedUser) {
          const assignee = await User.findById(nextAssignment.assignedUser).select('email firstName lastName').lean();
          if (assignee?.email) {
            notifyAppraisalStepAssigned(
              assignee.email, `${assignee.firstName} ${assignee.lastName}`,
              empName, nextStepConfig.name, appraisal.period,
            ).catch(() => {});
          }
        }
      }
    }

    res.json(appraisal);
  } catch (error) {
    res.status(500).json({ message: 'Error accepting appraisal', error });
  }
};

// Get Appraisal by ID
export const getAppraisalById = async (req: AuthRequest, res: Response) => {
  try {
    const appraisal = await Appraisal.findById(req.params.id)
      .populate('employee', 'firstName lastName email department')
      .populate('template')
      .populate('workflow')
      .populate('history.actor', 'firstName lastName');

    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });
    const isAdmin = ['hr_admin', 'appraisal_committee', 'super_admin'].includes(req.user?.role || '');
    if (appraisal.status === 'scheduled' && !isAdmin) return res.status(404).json({ message: 'Appraisal not found' });
    res.json(appraisal);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching appraisal', error });
  }
};

// Get Appraisals for User (My Appraisals)
export const getMyAppraisals = async (req: AuthRequest, res: Response) => {
  try {
    const appraisals = await Appraisal.find({ employee: req.user?._id, status: { $ne: 'scheduled' } })
      .populate('employee', 'firstName lastName email department division grade role')
      .populate('template')
      .populate('workflow')
      .populate('stepAssignments.assignedUser', 'firstName lastName')
      .sort({ createdAt: -1 });
    res.json(appraisals);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching appraisals', error });
  }
};

// Get Pending Appraisals (For Managers/Appraisers)
// This logic needs to be robust to find appraisals where the current user is the "manager"
// For now, we'll assume the user is a supervisor and find employees they supervise
// OR we can look at the workflow.
export const getPendingAppraisals = async (req: AuthRequest, res: Response) => {
  try {
    // Find users who report to this user
    const directReports = await User.find({ supervisor: req.user?._id });
    const reportIds = directReports.map(u => u._id);

    const appraisals = await Appraisal.find({
      employee: { $in: reportIds },
      status: 'manager_appraisal'
    })
    .populate('employee', 'firstName lastName')
    .populate('template', 'name');

    res.json(appraisals);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching pending appraisals', error });
  }
};

// Get All Appraisals (Admin/HR)
export const getAllAppraisals = async (req: Request, res: Response) => {
  try {
    const { employeeId, period } = req.query;
    const filter: Record<string, unknown> = {};
    if (employeeId) filter.employee = employeeId;
    if (typeof period === 'string' && period) filter.period = period;
    const appraisals = await Appraisal.find(filter)
      .populate('employee', 'firstName lastName email department')
      .populate('template', 'name')
      .populate('workflow')
      .populate('stepAssignments.assignedUser', 'firstName lastName')
      .sort({ createdAt: -1 });
    res.json(appraisals);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching all appraisals', error });
  }
};

// Get Appraisals assigned to the current user for review (Active Step)
export const getAssignedAppraisals = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?._id;
    
    // Find appraisals where the user is assigned to a step that is pending or in_progress
    const { period } = req.query;
    const appraisals = await Appraisal.find({
      'stepAssignments': {
        $elemMatch: {
          assignedUser: userId,
          status: { $in: ['pending', 'in_progress'] }
        }
      },
      status: { $nin: ['completed', 'scheduled'] },
      ...(typeof period === 'string' && period ? { period } : {}),
    })
    .populate('employee', 'firstName lastName email department')
    .populate('template')
    .populate('workflow');

    // Filter to only include appraisals where the *current* step is assigned to this user
    const activeAppraisals = appraisals.filter(appraisal => {
      if (!appraisal.workflow) return false;
      
      const workflow: any = appraisal.workflow;
      // Ensure currentStep is within bounds
      if (appraisal.currentStep >= workflow.steps.length) return false;

      const currentStepId = workflow.steps[appraisal.currentStep]._id || workflow.steps[appraisal.currentStep].id;
      
      // Find the assignment for this step
      const assignment = appraisal.stepAssignments.find(sa => sa.stepId === currentStepId.toString());
      
      return assignment && assignment.assignedUser?.toString() === userId?.toString();
    });

    // Populate after filtering: the filter above compares assignedUser as a raw id
    await Appraisal.populate(activeAppraisals, { path: 'stepAssignments.assignedUser', select: 'firstName lastName' });
    res.json(activeAppraisals);
  } catch (error) {
    console.error('Error fetching assigned appraisals:', error);
    res.status(500).json({ message: 'Error fetching assigned appraisals', error });
  }
};

// Delete Single Appraisal (Admin - returns employee to pending initiation)
export const deleteAppraisal = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    // Find the appraisal first to get employee and period info
    const appraisal = await Appraisal.findById(id);
    
    if (!appraisal) {
      return res.status(404).json({ message: 'Appraisal not found' });
    }

    const employeeId = appraisal.employee;
    const periodName = appraisal.period;

    // Delete the appraisal
    await Appraisal.findByIdAndDelete(id);
    await AppraisalDraft.deleteMany({ appraisal: id });

    // Find the period to get its ID
    const period = await AppraisalPeriod.findOne({ name: periodName });
    
    if (period) {
      // Reset the PeriodStaffAssignment to return employee to pending initiation
      await PeriodStaffAssignment.updateOne(
        { 
          employee: employeeId,
          period: period._id
        },
        { 
          isInitialized: false
          // Keep workflow and template for history
        }
      );
    }

    // Audit Log
    if (req.user) {
      await createAuditLog(
        req.user._id.toString(),
        'delete',
        'appraisal',
        id,
        `Deleted appraisal for employee ${employeeId} in period ${periodName}`,
        undefined,
        { employeeId, period: periodName }
      );
    }

    res.status(200).json({ 
      message: 'Appraisal deleted successfully. Employee returned to pending initiation.',
      employeeId,
      period: periodName
    });
  } catch (error) {
    console.error('Error deleting appraisal:', error);
    res.status(500).json({ message: 'Error deleting appraisal', error });
  }
};

// Delete All Appraisals (Admin Cleanup)
export const deleteAllAppraisals = async (req: AuthRequest, res: Response) => {
  try {
    const result = await Appraisal.deleteMany({});
    await AppraisalDraft.deleteMany({});
    res.status(200).json({ 
      message: 'All appraisals deleted successfully', 
      deletedCount: result.deletedCount 
    });

    // Audit Log
    if (result.deletedCount > 0) {
      // Since this is an admin action and user might not be in req.user if called internally (but it is an endpoint),
      // we check req.user.
      if (req.user) {
        await createAuditLog(
          req.user._id.toString(),
          'delete',
          'appraisal',
          'ALL',
          `Deleted all appraisals (${result.deletedCount} records)`,
          undefined,
          { deletedCount: result.deletedCount }
        );
      }
    }
  } catch (error) {
    console.error('Error deleting all appraisals:', error);
    res.status(500).json({ message: 'Error deleting all appraisals' });
  }
};
// Lock a question for editing
export const lockQuestion = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { questionId } = req.body;
    const userId = req.user?._id;

    const appraisal = await Appraisal.findById(id);
    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });

    // Check if already locked by someone else
    const existingLock = appraisal.lockedQuestions?.find(l => l.questionId === questionId);
    if (existingLock) {
      // Check if lock is expired (e.g., 5 minutes)
      const lockTime = new Date(existingLock.lockedAt).getTime();
      const now = new Date().getTime();
      const isExpired = (now - lockTime) > 5 * 60 * 1000;

      if (!isExpired && existingLock.lockedBy.toString() !== userId?.toString()) {
        return res.status(409).json({ 
          message: 'Question is locked by another user',
          lockedBy: existingLock.lockedBy 
        });
      }
      
      // If expired or owned by user, we update/refresh it below
    }

    // Remove existing lock for this question if any
    if (appraisal.lockedQuestions) {
      appraisal.lockedQuestions = appraisal.lockedQuestions.filter(l => l.questionId !== questionId);
    } else {
      appraisal.lockedQuestions = [];
    }

    // Add new lock
    appraisal.lockedQuestions.push({
      questionId,
      lockedBy: userId!,
      lockedAt: new Date()
    });

    await appraisal.save();
    res.json({ message: 'Question locked successfully', lockedAt: new Date() });
  } catch (error) {
    res.status(500).json({ message: 'Error locking question', error });
  }
};

// Unlock a question
export const unlockQuestion = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { questionId } = req.body;
    const userId = req.user?._id;

    const appraisal = await Appraisal.findById(id);
    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });

    if (appraisal.lockedQuestions) {
      // Only allow unlocking if user owns the lock or is admin
      const lock = appraisal.lockedQuestions.find(l => l.questionId === questionId);
      if (lock && lock.lockedBy.toString() === userId?.toString()) {
        appraisal.lockedQuestions = appraisal.lockedQuestions.filter(l => l.questionId !== questionId);
        await appraisal.save();
      }
    }

    res.json({ message: 'Question unlocked successfully' });
  } catch (error) {
    res.status(500).json({ message: 'Error unlocking question', error });
  }
};

// Save Committee Review (Shared Marks)
export const saveCommitteeReview = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { stepId, responses } = req.body; // responses: [{ questionId, response, score, comment }]
    const userId = req.user?._id;

    const appraisal = await Appraisal.findById(id);
    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });

    const review = appraisal.reviews.find(r => r.stepId === stepId);
    if (!review) return res.status(404).json({ message: 'Review step not found' });

    if (!review.isCommittee) {
       // Initialize committee fields if not present (migration/fallback)
       review.isCommittee = true;
       review.committeeMembers = review.committeeMembers || [];
       review.changeLog = review.changeLog || [];
    }

    // Add user to committee members if not present
    if (!review.committeeMembers?.some(m => m.toString() === userId?.toString())) {
      review.committeeMembers?.push(userId!);
    }

    // Process updates and log changes
    responses.forEach((update: any) => {
      const existingResponseIndex = review.responses.findIndex(r => r.questionId === update.questionId);
      let oldValue = null;

      if (existingResponseIndex >= 0) {
        oldValue = review.responses[existingResponseIndex].score; // Tracking score changes primarily
        review.responses[existingResponseIndex] = { ...review.responses[existingResponseIndex], ...update };
      } else {
        review.responses.push(update);
      }

      // Log change if score changed
      if (update.score !== undefined && update.score !== oldValue) {
        review.changeLog?.push({
          questionId: update.questionId,
          oldValue,
          newValue: update.score,
          changedBy: userId!,
          timestamp: new Date()
        });
      }
    });

    // Update timestamp
    review.submittedAt = new Date(); // Update last modified time
    review.status = 'in_progress';

    await appraisal.save();

    // Audit Log
    await createAuditLog(
      req.user?._id?.toString()!,
      'committee_review',
      'appraisal',
      appraisal._id.toString(),
      `Committee review updated by ${req.user?._id?.toString()}`,
      undefined,
      { stepId, updates: responses.length }
    );

    res.json(appraisal);
  } catch (error) {
    res.status(500).json({ message: 'Error saving committee review', error });
  }
};

// Save Individual Commendation
export const saveCommendation = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { stepId, comment } = req.body;
    const userId = req.user?._id;

    const appraisal = await Appraisal.findById(id);
    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });

    const review = appraisal.reviews.find(r => r.stepId === stepId);
    if (!review) return res.status(404).json({ message: 'Review step not found' });

    review.commendations = review.commendations || [];
    
    // Check if user already has a commendation
    const existingIndex = review.commendations.findIndex(c => c.userId.toString() === userId?.toString());
    if (existingIndex >= 0) {
      review.commendations[existingIndex].comment = comment;
      review.commendations[existingIndex].submittedAt = new Date();
    } else {
      review.commendations.push({
        userId: userId!,
        comment,
        submittedAt: new Date()
      });
    }

    await appraisal.save();
    res.json(appraisal);
  } catch (error) {
    res.status(500).json({ message: 'Error saving commendation', error });
  }
};

// Admin Edit Appraisal (Post-completion override)
export const adminEditAppraisal = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { reviews, overallScore, finalComments } = req.body;
    
    // Permission check
    if (!['hr_admin', 'appraisal_committee', 'super_admin'].includes(req.user?.role || '')) {
      return res.status(403).json({ message: 'Not authorized to edit completed appraisals' });
    }

    const appraisal = await Appraisal.findById(id);
    if (!appraisal) return res.status(404).json({ message: 'Appraisal not found' });

    // Ensure appraisal is completed (or pending_employee_review if we want to allow editing then too, but usually completed)
    // The frontend checks for 'completed', so we'll enforce that or at least allow it.

    // Prepare edit history entry
    // Ideally we diff changes, but for now we just log the event
    const editEntry = {
      editor: req.user?._id,
      timestamp: new Date(),
      changes: [] // TODO: Detailed diffing if needed
    };

    // Update adminEditedVersion
    if (!appraisal.adminEditedVersion) {
      appraisal.adminEditedVersion = {
        reviews: [],
        editHistory: []
      } as any;
    }

    // Save old state to history if needed? Or just append to editHistory list
    appraisal.adminEditedVersion!.editHistory.push(editEntry as any);

    // Update fields
    appraisal.adminEditedVersion!.reviews = reviews;
    appraisal.adminEditedVersion!.overallScore = overallScore;
    appraisal.adminEditedVersion!.finalComments = finalComments;
    appraisal.adminEditedVersion!.editedBy = req.user!._id;
    appraisal.adminEditedVersion!.editedAt = new Date();
    
    appraisal.isAdminEdited = true;

    // Optional: Should we update the MAIN fields too?
    // If reports use main fields, we might want to sync them OR ensure reports check adminEditedVersion.
    // The implementation of reports I saw earlier DOES check adminEditedVersion.
    // So we keep them separate to preserve original history?
    // However, for simplified querying, some systems overwrite.
    // Based on the frontend logic: "Use admin-edited reviews if present; otherwise use original reviews"
    // And report logic: "const overallRating = app.adminEditedVersion?.overallScore ?? app.overallScore"
    // So keeping them separate is correct for this architecture.

    await appraisal.save();

    // Audit Log
    await createAuditLog(
      req.user?._id?.toString()!,
      'admin_edit',
      'appraisal',
      appraisal._id.toString(),
      `Appraisal admin-edited by ${req.user?.firstName} ${req.user?.lastName}`
    );

    res.json(appraisal);
  } catch (error) {
    console.error('Error in admin edit:', error);
    res.status(500).json({ message: 'Error saving admin edits', error });
  }
};
