/**
 * Step 2 — Protected job CRUD subset for the logged-in user.
 * Mounted in server.js at /api/jobs with requireAuth so every handler sees req.session.user.
 */
const express = require("express");
const mongoose = require("mongoose");
const Job = require("../models/Job");
const InterviewHistory = require("../models/InterviewHistory");
const { ALLOWED_STATUSES } = Job;

const router = express.Router();

function sessionUserId(req) {
  return req.session.user.id;
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

/**
 * POST /api/jobs
 * Body: { company, role, jd, status?, notes? }
 * status defaults to "saved" in the model if omitted.
 */
router.post("/", async (req, res) => {
  try {
    const { company, role, jd, status, notes } = req.body;

    if (!isNonEmptyString(company) || !isNonEmptyString(role) || !isNonEmptyString(jd)) {
      return res.status(400).json({
        error: "Validation failed.",
        details: "company, role, and jd are required and must be non-empty strings.",
      });
    }

    if (status !== undefined && !ALLOWED_STATUSES.includes(status)) {
      return res.status(400).json({
        error: "Invalid status.",
        details: `status must be one of: ${ALLOWED_STATUSES.join(", ")}.`,
        allowedStatuses: ALLOWED_STATUSES,
      });
    }

    if (notes !== undefined && typeof notes !== "string") {
      return res.status(400).json({
        error: "Validation failed.",
        details: "notes must be a string when provided.",
      });
    }

    const job = await Job.create({
      userId: new mongoose.Types.ObjectId(sessionUserId(req)),
      company: company.trim(),
      role: role.trim(),
      jd: jd.trim(),
      ...(status !== undefined ? { status } : {}),
      ...(notes !== undefined ? { notes: notes.trim() } : {}),
    });

    return res.status(201).json({
      message: "Job created.",
      job: job.toAPI(),
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Could not create job." });
  }
});

/**
 * GET /api/jobs
 * Lists all jobs belonging to the current user (newest first).
 */
router.get("/", async (req, res) => {
  try {
    const jobs = await Job.find({ userId: sessionUserId(req) })
      .sort({ updatedAt: -1 })
      .lean();

    const list = jobs.map((j) => ({
      id: j._id.toString(),
      userId: j.userId.toString(),
      company: j.company,
      role: j.role,
      jd: j.jd,
      status: j.status,
      notes: j.notes,
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
    }));

    return res.json({
      message: "OK",
      count: list.length,
      jobs: list,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Could not load jobs." });
  }
});

/**
 * PATCH /api/jobs/:id/status
 * Body: { status } — only this field is updated; job must belong to the current user.
 */
router.patch("/:id/status", async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        error: "Invalid job id.",
        details: "id must be a valid MongoDB ObjectId.",
      });
    }

    if (status === undefined || typeof status !== "string") {
      return res.status(400).json({
        error: "Validation failed.",
        details: "Request body must include a string field: status.",
      });
    }

    if (!ALLOWED_STATUSES.includes(status)) {
      return res.status(400).json({
        error: "Invalid status.",
        details: `status must be one of: ${ALLOWED_STATUSES.join(", ")}.`,
        allowedStatuses: ALLOWED_STATUSES,
      });
    }

    const job = await Job.findOneAndUpdate(
      { _id: id, userId: sessionUserId(req) },
      { $set: { status } },
      { new: true, runValidators: true }
    );

    if (!job) {
      return res.status(404).json({
        error: "Job not found.",
        details: "No job with this id exists for your account.",
      });
    }

    return res.json({
      message: "Status updated.",
      job: job.toAPI(),
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Could not update status." });
  }
});

/**
 * PATCH /api/jobs/:id
 * Updates company, role, jd, notes, and/or status for the job if it belongs to the current user.
 * Send at least one field. Partial updates are allowed.
 */
router.patch("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const { company, role, jd, notes, status } = req.body;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        error: "Invalid job id.",
        details: "id must be a valid MongoDB ObjectId.",
      });
    }

    const updates = {};

    if (company !== undefined) {
      if (!isNonEmptyString(company)) {
        return res.status(400).json({
          error: "Validation failed.",
          details: "company must be a non-empty string when provided.",
        });
      }
      updates.company = company.trim();
    }
    if (role !== undefined) {
      if (!isNonEmptyString(role)) {
        return res.status(400).json({
          error: "Validation failed.",
          details: "role must be a non-empty string when provided.",
        });
      }
      updates.role = role.trim();
    }
    if (jd !== undefined) {
      if (!isNonEmptyString(jd)) {
        return res.status(400).json({
          error: "Validation failed.",
          details: "jd must be a non-empty string when provided.",
        });
      }
      updates.jd = jd.trim();
    }
    if (notes !== undefined) {
      if (typeof notes !== "string") {
        return res.status(400).json({
          error: "Validation failed.",
          details: "notes must be a string when provided.",
        });
      }
      updates.notes = notes.trim();
    }
    if (status !== undefined) {
      if (typeof status !== "string" || !ALLOWED_STATUSES.includes(status)) {
        return res.status(400).json({
          error: "Invalid status.",
          details: `status must be one of: ${ALLOWED_STATUSES.join(", ")}.`,
          allowedStatuses: ALLOWED_STATUSES,
        });
      }
      updates.status = status;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        error: "Nothing to update.",
        details: "Send at least one of: company, role, jd, notes, status.",
      });
    }

    const job = await Job.findOneAndUpdate(
      { _id: id, userId: sessionUserId(req) },
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!job) {
      return res.status(404).json({
        error: "Job not found.",
        details: "No job with this id exists for your account.",
      });
    }

    return res.json({
      message: "Job updated.",
      job: job.toAPI(),
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Could not update job." });
  }
});

/**
 * DELETE /api/jobs/:id
 * Removes the job only if it belongs to the current user.
 */
router.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        error: "Invalid job id.",
        details: "id must be a valid MongoDB ObjectId.",
      });
    }

    const deleted = await Job.findOneAndDelete({ _id: id, userId: sessionUserId(req) });

    if (!deleted) {
      return res.status(404).json({
        error: "Job not found.",
        details: "No job with this id exists for your account.",
      });
    }

    await InterviewHistory.deleteMany({ userId: sessionUserId(req), jobId: id });

    return res.status(200).json({ message: "Job deleted." });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Could not delete job." });
  }
});

module.exports = router;
