/**
 * Step 2 — Job model: one document per role/company the user is tracking.
 * userId ties each job to the logged-in account (see routes/jobs.js).
 * createdAt / updatedAt come from { timestamps: true }.
 */
const mongoose = require("mongoose");

/** Allowed pipeline values for the job search tracker. */
const ALLOWED_STATUSES = ["saved", "applied", "oa", "interview", "rejected", "offer"];

/** Interview practice: AI-generated questions saved per job (most recent also surfaced in UI). */
const savedInterviewQuestionSchema = new mongoose.Schema(
  {
    text: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: ["behavioral", "technical"],
      required: true,
    },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const jobSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    company: { type: String, required: true, trim: true },
    role: { type: String, required: true, trim: true },
    /** Job description text (or a pasted JD). */
    jd: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ALLOWED_STATUSES,
      default: "saved",
    },
    notes: { type: String, default: "", trim: true },
    /** Last N generated interview questions for this job (newest at end). */
    savedInterviewQuestions: {
      type: [savedInterviewQuestionSchema],
      default: () => [],
    },
  },
  { timestamps: true }
);

/** Shape returned from API routes (plain object, id as string). */
jobSchema.methods.toAPI = function toAPI() {
  return {
    id: this._id.toString(),
    userId: this.userId.toString(),
    company: this.company,
    role: this.role,
    jd: this.jd,
    status: this.status,
    notes: this.notes,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

const Job = mongoose.model("Job", jobSchema);

module.exports = Job;
module.exports.ALLOWED_STATUSES = ALLOWED_STATUSES;
