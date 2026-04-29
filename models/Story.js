/**
 * Interview Story Library — reusable STAR-style assets from resume, interview, or replay.
 */
const mongoose = require("mongoose");

const STORY_CATEGORIES = ["teamwork", "leadership", "conflict", "failure", "impact"];

const SOURCE_TYPES = ["resume", "interview", "replay"];

const storySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    category: {
      type: String,
      enum: STORY_CATEGORIES,
      required: true,
      index: true,
    },
    summary: { type: String, default: "", trim: true, maxlength: 2000 },
    /** Full narrative the candidate can tell aloud or paste. */
    content: { type: String, default: "", trim: true, maxlength: 32000 },
    situation: { type: String, default: "", trim: true, maxlength: 8000 },
    task: { type: String, default: "", trim: true, maxlength: 8000 },
    action: { type: String, default: "", trim: true, maxlength: 8000 },
    result: { type: String, default: "", trim: true, maxlength: 8000 },
    takeaway: { type: String, default: "", trim: true, maxlength: 8000 },
    bestUsedFor: {
      type: [String],
      default: () => [],
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.length <= 24;
        },
        message: "At most 24 bestUsedFor prompts.",
      },
    },
    sourceType: {
      type: String,
      enum: SOURCE_TYPES,
      required: true,
    },
    /** Optional id of originating record (e.g. InterviewHistory _id as string). */
    sourceId: { type: String, default: "", trim: true, maxlength: 64 },
    relatedJobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Job",
      default: null,
      index: true,
    },
    relatedRole: { type: String, default: "", trim: true, maxlength: 400 },
    tags: {
      type: [String],
      default: () => [],
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.length <= 32;
        },
        message: "At most 32 tags.",
      },
    },
  },
  { timestamps: true }
);

storySchema.index({ userId: 1, category: 1, updatedAt: -1 });
storySchema.index({ userId: 1, updatedAt: -1 });

function toAPI(doc) {
  if (!doc) return null;
  const o = typeof doc.toObject === "function" ? doc.toObject() : doc;
  return {
    id: o._id.toString(),
    userId: o.userId.toString(),
    title: o.title,
    category: o.category,
    summary: o.summary || "",
    content: o.content || "",
    situation: o.situation || "",
    task: o.task || "",
    action: o.action || "",
    result: o.result || "",
    takeaway: o.takeaway || "",
    bestUsedFor: Array.isArray(o.bestUsedFor) ? o.bestUsedFor : [],
    sourceType: o.sourceType,
    sourceId: o.sourceId || "",
    relatedJobId: o.relatedJobId ? o.relatedJobId.toString() : null,
    relatedRole: o.relatedRole || "",
    tags: Array.isArray(o.tags) ? o.tags : [],
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}

const Story = mongoose.model("Story", storySchema);

module.exports = Story;
module.exports.STORY_CATEGORIES = STORY_CATEGORIES;
module.exports.SOURCE_TYPES = SOURCE_TYPES;
module.exports.storyToAPI = toAPI;
