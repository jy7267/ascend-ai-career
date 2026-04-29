/**
 * User flashcards — short front/back pairs, often generated from stories, interview practice, or replay.
 */
const mongoose = require("mongoose");

const FLASHCARD_CATEGORIES = ["teamwork", "leadership", "conflict", "failure", "impact"];

const FLASHCARD_SOURCE_TYPES = ["story", "interview", "replay"];

const flashcardSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    front: { type: String, required: true, trim: true, maxlength: 600 },
    back: { type: String, required: true, trim: true, maxlength: 4000 },
    category: {
      type: String,
      enum: FLASHCARD_CATEGORIES,
      default: "impact",
      index: true,
    },
    sourceType: {
      type: String,
      enum: FLASHCARD_SOURCE_TYPES,
      required: true,
      index: true,
    },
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
          return Array.isArray(arr) && arr.length <= 24;
        },
        message: "At most 24 tags.",
      },
    },
  },
  { timestamps: true }
);

flashcardSchema.index({ userId: 1, updatedAt: -1 });
flashcardSchema.index({ userId: 1, category: 1, sourceType: 1 });

function flashcardToAPI(doc) {
  if (!doc) return null;
  const o = typeof doc.toObject === "function" ? doc.toObject() : doc;
  return {
    id: o._id.toString(),
    userId: o.userId.toString(),
    front: o.front,
    back: o.back,
    category: o.category,
    sourceType: o.sourceType,
    sourceId: o.sourceId || "",
    relatedJobId: o.relatedJobId ? o.relatedJobId.toString() : null,
    relatedRole: o.relatedRole || "",
    tags: Array.isArray(o.tags) ? o.tags : [],
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}

const Flashcard = mongoose.model("Flashcard", flashcardSchema);

module.exports = Flashcard;
module.exports.FLASHCARD_CATEGORIES = FLASHCARD_CATEGORIES;
module.exports.FLASHCARD_SOURCE_TYPES = FLASHCARD_SOURCE_TYPES;
module.exports.flashcardToAPI = flashcardToAPI;
