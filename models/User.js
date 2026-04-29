/**
 * User model: stores account credentials for the job-search app.
 * Passwords are never stored in plain text — they are hashed before save.
 */
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const userSchema = new mongoose.Schema(
  {
    // Unique login identifier; stored lowercase for consistent lookups
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    /** Public handle; unique when set. Used for login (with email). Stored lowercase. */
    username: {
      type: String,
      trim: true,
      lowercase: true,
      minlength: 3,
      maxlength: 32,
      match: /^[a-z0-9_]+$/,
      sparse: true,
      unique: true,
    },
    // Always stored as a bcrypt hash (see pre("save") hook below)
    password: {
      type: String,
      required: true,
      minlength: 6,
    },
    /** Free-text: roles, level, companies, locations — shown & edited on the dashboard. */
    targetRoles: {
      type: String,
      default: "",
      trim: true,
      maxlength: 3000,
    },
    /**
     * Mirrors whether a non-empty resume draft exists. Updated by PUT /api/resume/draft
     * (not by dashboard profile). Kept in sync with savedResumeText for queries and APIs.
     */
    hasResume: {
      type: Boolean,
      default: false,
    },
    /**
     * Plain-text resume the user saved on the Resume page (same cap as AI paste limit).
     * Not sent to Gemini until they click Generate.
     */
    savedResumeText: {
      type: String,
      default: "",
      maxlength: 48000,
    },
  },
  { timestamps: true }
);

/**
 * Before saving a new user or updating the password field,
 * replace the plain password with a bcrypt hash.
 */
userSchema.pre("save", async function hashPassword() {
  if (!this.isModified("password")) {
    return;
  }
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

/**
 * Compare a login attempt password with the stored hash.
 */
userSchema.methods.comparePassword = function comparePassword(candidate) {
  return bcrypt.compare(candidate, this.password);
};

module.exports = mongoose.model("User", userSchema);
