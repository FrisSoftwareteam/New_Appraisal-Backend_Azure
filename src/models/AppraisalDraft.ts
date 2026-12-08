import mongoose, { Schema, Document } from 'mongoose';
import { IAppraisalResponse } from './Appraisal';

// Unfinished review saved by an appraiser. Kept out of Appraisal.reviews so it never shows as submitted data.
export interface IAppraisalDraft extends Document {
  appraisal: mongoose.Types.ObjectId;
  stepId: string;
  user: mongoose.Types.ObjectId;
  responses: IAppraisalResponse[];
  comments?: string;
  createdAt: Date;
  updatedAt: Date;
}

const AppraisalDraftSchema: Schema = new Schema({
  appraisal: { type: Schema.Types.ObjectId, ref: 'Appraisal', required: true },
  stepId: { type: String, required: true },
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  responses: { type: [Schema.Types.Mixed], default: [] },
  comments: { type: String },
}, { timestamps: true });

AppraisalDraftSchema.index({ appraisal: 1, stepId: 1, user: 1 }, { unique: true });

export default mongoose.model<IAppraisalDraft>('AppraisalDraft', AppraisalDraftSchema);
