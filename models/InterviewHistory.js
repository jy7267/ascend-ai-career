/**
 * Saved interview practice sessions: one document per successful /api/interview/evaluate run.
 */
const mongoose = require("mongoose");

const interviewHistorySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Job",
      required: true,
      index: true,
    },
    question: { type: String, required: true, trim: true },
    /** Behavioral vs technical interview question (from practice UI). */
    questionCategory: {
      type: String,
      enum: ["behavioral", "technical"],
      default: "behavioral",
    },
    answer: { type: String, required: true, trim: true },
    clarity: { type: Number, required: true, min: 1, max: 7 },
    structure: { type: Number, required: true, min: 1, max: 7 },
    impact: { type: Number, required: true, min: 1, max: 7 },
    roleAlignment: { type: Number, required: true, min: 1, max: 7 },
    feedback: { type: String, required: true, trim: true },
    refinedAnswer: { type: String, required: true, trim: true },
  },
  { timestamps: true }
);

interviewHistorySchema.index({ userId: 1, createdAt: -1 });
interviewHistorySchema.index({ userId: 1, jobId: 1, createdAt: -1 });

module.exports = mongoose.model("InterviewHistory", interviewHistorySchema);
