import mongoose, { Document, Schema } from 'mongoose';

export const LEAVE_TYPES = ['annual_leave', 'casual_leave', 'compassionate_leave', 'maternity_leave', 'exam_leave', 'leave_of_absence'] as const;
export const LEAVE_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export const APPROVAL_STEP_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const LEAVE_ALLOWANCE_OPTIONS = ['already_claimed', 'required', 'not_required'] as const;
export const LEAVE_SOURCES = ['application', 'hr_record'] as const;
export const RETURN_STATUSES = ['not_marked', 'pending_confirmation', 'confirmed', 'rejected'] as const;

export type LeaveType = (typeof LEAVE_TYPES)[number];
export type LeaveRequestStatus = (typeof LEAVE_REQUEST_STATUSES)[number];
export type ApprovalStepStatus = (typeof APPROVAL_STEP_STATUSES)[number];
export type LeaveAllowanceType = (typeof LEAVE_ALLOWANCE_OPTIONS)[number];
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export interface IApprovalStep {
  label: string;
  approverId: mongoose.Types.ObjectId | null;
  approverName: string;
  approverRole?: string | null;
  status: ApprovalStepStatus;
  comment?: string;
  actionAt?: Date;
}

export interface ILeaveRequest extends Document {
  applicantId: mongoose.Types.ObjectId;
  applicantName: string;
  department: string;
  division: string;

  leaveType: LeaveType;
  startDateKey: string;
  endDateKey: string;
  reason: string;
  leaveAllowance: LeaveAllowanceType;

  approvalSteps: IApprovalStep[];
  currentStep: number;
  status: LeaveRequestStatus;

  exceptionId?: mongoose.Types.ObjectId;

  returnStatus: ReturnStatus;
  actualReturnDateKey?: string;
  returnMarkedAt?: Date;
  returnReviewedById?: mongoose.Types.ObjectId;
  returnReviewedByName?: string;
  returnReviewedAt?: Date;
  returnReviewNote?: string;
  daysRefunded?: number;

  source: (typeof LEAVE_SOURCES)[number];
  recordedByName?: string;

  createdAt: Date;
  updatedAt: Date;
}

const ApprovalStepSchema = new Schema<IApprovalStep>(
  {
    label: { type: String, required: true, trim: true },
    approverId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approverName: { type: String, required: true, trim: true },
    approverRole: { type: String, default: null },
    status: {
      type: String,
      enum: APPROVAL_STEP_STATUSES,
      default: 'pending',
    },
    comment: { type: String, trim: true, maxlength: 600 },
    actionAt: { type: Date },
  },
  { _id: false }
);

const LeaveRequestSchema = new Schema<ILeaveRequest>(
  {
    applicantId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    applicantName: { type: String, required: true, trim: true },
    department: { type: String, required: true, trim: true },
    division: { type: String, required: true, trim: true },

    leaveType: { type: String, enum: LEAVE_TYPES, required: true, index: true },
    startDateKey: { type: String, required: true },
    endDateKey: { type: String, required: true },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    leaveAllowance: {
      type: String,
      enum: LEAVE_ALLOWANCE_OPTIONS,
      required: true,
      default: 'not_required'
    },

    approvalSteps: { type: [ApprovalStepSchema], required: true },
    currentStep: { type: Number, default: 0 },
    status: {
      type: String,
      enum: LEAVE_REQUEST_STATUSES,
      default: 'pending',
      index: true,
    },

    exceptionId: { type: Schema.Types.ObjectId, ref: 'AttendanceException' },

    returnStatus: { type: String, enum: RETURN_STATUSES, default: 'not_marked', index: true },
    actualReturnDateKey: { type: String },
    returnMarkedAt: { type: Date },
    returnReviewedById: { type: Schema.Types.ObjectId, ref: 'User' },
    returnReviewedByName: { type: String, trim: true, maxlength: 120 },
    returnReviewedAt: { type: Date },
    returnReviewNote: { type: String, trim: true, maxlength: 600 },
    daysRefunded: { type: Number },

    // hr_record = past leave entered by HR rather than applied for through the workflow
    source: { type: String, enum: LEAVE_SOURCES, default: 'application' },
    recordedByName: { type: String, trim: true, maxlength: 120 },
  },
  { timestamps: true }
);

LeaveRequestSchema.index({ applicantId: 1, status: 1 });
LeaveRequestSchema.index({ 'approvalSteps.approverId': 1, status: 1 });
LeaveRequestSchema.index({ startDateKey: 1, endDateKey: 1 });

export default mongoose.model<ILeaveRequest>('LeaveRequest', LeaveRequestSchema);
