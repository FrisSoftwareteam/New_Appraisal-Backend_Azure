import mongoose, { Schema, Document } from 'mongoose';

export type QuestionType = "rating" | "text" | "multiple_choice" | "attendance" | "punctuality";

/**
 * Marks a question as the source of a training signal so the Training module can
 * discover it by tag instead of by hardcoded question id.
 */
export const TRAINING_SIGNAL_KINDS = [
  'employee_need',
  'appraiser_recommendation',
  'action_recommended'
] as const;

export type TrainingSignalKind = (typeof TRAINING_SIGNAL_KINDS)[number];

export interface IAppraisalQuestion {
  id: string;
  text: string;
  type: 'rating' | 'text' | 'multiple_choice' | 'attendance' | 'punctuality';
  category: string;
  subsection?: string;
  weight: number;
  options?: { label: string; score: number }[];
  ratingLabels?: Record<number, string>;
  maxScore: number;
  isRequired: boolean;
  isScored: boolean;
  correctAnswer?: string;
  trainingSignal?: TrainingSignalKind;
  /** Attendance questions only: office days required per week (1–4). Unset = every weekday. */
  requiredDaysPerWeek?: number;
}

export interface IAppraisalTemplate extends Document {
  name: string;
  description: string;
  questions: IAppraisalQuestion[];
  applicableGrades: string[];
  applicableDepartments: string[];
  assignedUsers?: mongoose.Types.ObjectId[];
  status: 'draft' | 'pending_approval' | 'active' | 'archived' | 'rejected';
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const AppraisalQuestionSchema: Schema = new Schema({
  id: { type: String, required: true },
  text: { type: String, required: true },
  type: {
    type: String,
    enum: ["rating", "text", "multiple_choice", "attendance", "punctuality"],
    required: true
  },
  category: { type: String, required: true },
  subsection: { type: String },
  weight: { type: Number, default: 0 },
  options: [{
    label: { type: String },
    score: { type: Number }
  }],
  ratingLabels: { type: Map, of: String },
  maxScore: { type: Number, default: 5 },
  isRequired: { type: Boolean, default: true },
  isScored: { type: Boolean, default: true },
  // The template editor has always written this for multiple_choice questions; without
  // the field declared, strict mode silently dropped it on save.
  correctAnswer: { type: String },
  trainingSignal: { type: String, enum: TRAINING_SIGNAL_KINDS },
  requiredDaysPerWeek: { type: Number, min: 1, max: 5 },
});

const AppraisalTemplateSchema: Schema = new Schema({
  name: { type: String, required: true },
  description: { type: String },
  questions: [AppraisalQuestionSchema],
  applicableGrades: [{ type: String }],
  applicableDepartments: [{ type: String }],
  assignedUsers: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  status: {
    type: String,
    enum: ['draft', 'pending_approval', 'active', 'archived', 'rejected'],
    default: 'draft'
  },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true });

export default mongoose.model<IAppraisalTemplate>('AppraisalTemplate', AppraisalTemplateSchema);
