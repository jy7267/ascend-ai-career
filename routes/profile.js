/**
 * Logged-in user profile fields (target search focus, one-time username).
 * Resume “has draft” is driven by PUT /api/resume/draft (savedResumeText + hasResume), not PATCH here.
 * PATCH /api/profile — does not change email/password here.
 */
const express = require("express");
const User = require("../models/User");
const { normalizeUsername, isValidUsername } = require("../lib/username");

const router = express.Router();

const MAX_TARGET_ROLES = 3000;

/**
 * PATCH /api/profile
 * Body: { targetRoles?: string, username?: string }
 * `username` is accepted only when the account does not already have one (claim once).
 */
router.patch("/", async (req, res) => {
  try {
    const { targetRoles, username } = req.body;
    const updates = {};

    if (username !== undefined && String(username).trim() !== "") {
      const existing = await User.findById(req.session.user.id).select("username").lean();
      if (existing && existing.username) {
        return res.status(400).json({
          error: "Username already set.",
          details: "Your account already has a username; it cannot be changed here.",
        });
      }
      const u = normalizeUsername(username);
      if (!isValidUsername(u)) {
        return res.status(400).json({
          error: "Invalid username.",
          details: "Use 3–32 characters: letters, numbers, underscores only. No reserved words.",
        });
      }
      updates.username = u;
    }

    if (targetRoles !== undefined) {
      if (typeof targetRoles !== "string") {
        return res.status(400).json({
          error: "Validation failed.",
          details: "targetRoles must be a string.",
        });
      }
      if (targetRoles.length > MAX_TARGET_ROLES) {
        return res.status(400).json({
          error: "Validation failed.",
          details: `targetRoles must be at most ${MAX_TARGET_ROLES} characters.`,
        });
      }
      updates.targetRoles = targetRoles.trim();
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        error: "Nothing to update.",
        details: "Send targetRoles and/or username in the JSON body.",
      });
    }

    let user;
    try {
      user = await User.findByIdAndUpdate(req.session.user.id, { $set: updates }, { new: true, runValidators: true }).select(
        "email username targetRoles savedResumeText"
      );
    } catch (err) {
      if (err.code === 11000) {
        return res.status(409).json({ error: "This username is already taken." });
      }
      throw err;
    }

    if (!user) {
      return res.status(404).json({ error: "User not found." });
    }

    const savedTxt = typeof user.savedResumeText === "string" ? user.savedResumeText.trim() : "";
    const payload = {
      message: "Profile updated.",
      profile: {
        email: user.email,
        username: user.username || "",
        targetRoles: user.targetRoles || "",
        hasResume: savedTxt.length > 0,
      },
    };

    if (updates.username && req.session.user) {
      req.session.user.username = user.username || "";
      return req.session.save((saveErr) => {
        if (saveErr) console.error("session save after username:", saveErr);
        return res.json(payload);
      });
    }

    return res.json(payload);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Could not update profile." });
  }
});

module.exports = router;
