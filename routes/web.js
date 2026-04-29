/**
 * Server-rendered product UI (EJS + public CSS/JS).
 * Uses session for auth; does not modify /api/* handlers — only calls the same DB models where helpful.
 */
const express = require("express");
const Job = require("../models/Job");
const User = require("../models/User");
const requireUserPage = require("../middleware/requireUserPage");
const { getDashboardBundleForUser } = require("../lib/dashboardBundle");

const router = express.Router();

const APP_NAME = "Ascend";

function baseLocals(req, extra = {}) {
  return {
    appName: APP_NAME,
    user: req.session.user,
    ...extra,
  };
}

/** Logged-in users skip marketing site. */
function redirectIfAuthed(req, res, next) {
  if (req.session.user) {
    return res.redirect("/dashboard");
  }
  next();
}

function serializeJob(j) {
  return {
    id: j._id.toString(),
    userId: j.userId.toString(),
    company: j.company,
    role: j.role,
    jd: j.jd,
    status: j.status,
    notes: j.notes,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
}

/** Dropdown shape for Resume / Interview pages (id, label, split fields for UI). */
function jobOptionFromLeanDoc(d) {
  const company = d.company != null ? String(d.company) : "";
  const role = d.role != null ? String(d.role) : "";
  return {
    id: d._id.toString(),
    label: `${company} — ${role}`,
    company,
    role,
  };
}

// --- Public ---

router.get("/", redirectIfAuthed, (_req, res) => {
  res.render("landing", {
    layout: false,
    title: APP_NAME,
    appName: APP_NAME,
  });
});

router.get("/login", redirectIfAuthed, (req, res) => {
  const q = req.query.next;
  const nextUrl =
    typeof q === "string" && q.startsWith("/") && !q.startsWith("//") ? q : "/dashboard";
  res.render("login", {
    layout: "layouts/auth",
    title: "Login",
    appName: APP_NAME,
    nextUrl,
  });
});

router.get("/signup", redirectIfAuthed, (_req, res) => {
  res.render("signup", {
    layout: "layouts/auth",
    title: "Sign up",
    appName: APP_NAME,
  });
});

// --- App (session required) ---

router.get("/dashboard", requireUserPage, async (req, res) => {
  const bundle = await getDashboardBundleForUser(req.session.user.id);
  res.render("dashboard", baseLocals(req, {
    title: "Dashboard",
    currentPath: "/dashboard",
    jobStats: bundle.jobStats,
    profile: bundle.profile,
    coaching: bundle.coaching,
  }));
});

router.get("/jobs", requireUserPage, async (req, res, next) => {
  try {
    const docs = await Job.find({ userId: req.session.user.id }).sort({ updatedAt: -1 }).lean();
    const jobs = docs.map(serializeJob);
    const jobsJson = JSON.stringify(jobs).replace(/</g, "\\u003c");
    res.render("jobs", baseLocals(req, { title: "Jobs", currentPath: "/jobs", jobs, jobsJson, allowedStatuses: Job.ALLOWED_STATUSES }));
  } catch (e) {
    next(e);
  }
});

router.get("/resume", requireUserPage, async (req, res, next) => {
  try {
    const [docs, userDoc] = await Promise.all([
      Job.find({ userId: req.session.user.id }).sort({ updatedAt: -1 }).select("company role _id").lean(),
      User.findById(req.session.user.id).select("savedResumeText").lean(),
    ]);
    const jobOptions = docs.map(jobOptionFromLeanDoc);
    const savedResumeText = typeof userDoc?.savedResumeText === "string" ? userDoc.savedResumeText : "";
    res.render("resume", baseLocals(req, { title: "Resume", currentPath: "/resume", jobOptions, savedResumeText }));
  } catch (e) {
    next(e);
  }
});

router.get("/interview", requireUserPage, async (req, res, next) => {
  try {
    const docs = await Job.find({ userId: req.session.user.id }).sort({ updatedAt: -1 }).select("company role _id").lean();
    const jobOptions = docs.map(jobOptionFromLeanDoc);
    res.render("interview", baseLocals(req, { title: "Interview", currentPath: "/interview", jobOptions }));
  } catch (e) {
    next(e);
  }
});

router.get("/interview/history", requireUserPage, (req, res) => {
  res.redirect(302, "/interview#interview-practice-history");
});

router.get("/interview/history/:id", requireUserPage, async (req, res, next) => {
  try {
    const docs = await Job.find({ userId: req.session.user.id }).sort({ updatedAt: -1 }).select("company role _id").lean();
    const jobOptions = docs.map(jobOptionFromLeanDoc);
    res.render(
      "interview-history-detail",
      baseLocals(req, {
        title: "Practice session",
        currentPath: "/interview",
        jobOptions,
        historyId: req.params.id,
      })
    );
  } catch (e) {
    next(e);
  }
});

router.get("/preparation", requireUserPage, (req, res) => {
  res.render("preparation", baseLocals(req, { title: "Preparation Hub", currentPath: "/preparation" }));
});

function trackerStatusLabel(status) {
  const labels = {
    saved: "Saved",
    applied: "Applied",
    oa: "Online assessment",
    interview: "Interview",
    rejected: "Rejected",
    offer: "Offer",
  };
  const s = String(status || "").trim();
  return labels[s] || (s ? s.charAt(0).toUpperCase() + s.slice(1) : "Unknown");
}

router.get("/replay", requireUserPage, async (req, res, next) => {
  try {
    const docs = await Job.find({ userId: req.session.user.id }).sort({ updatedAt: -1 }).lean();
    const sessions = docs.map((d) => ({
      id: d._id.toString(),
      title: `${d.company} — ${d.role}`,
      subtitle: `Updated ${new Date(d.updatedAt).toLocaleDateString()}`,
      status: d.status,
      statusLabel: trackerStatusLabel(d.status),
    }));
    res.render("replay", baseLocals(req, { title: "Replay & Insights", currentPath: "/replay", sessions }));
  } catch (e) {
    next(e);
  }
});

module.exports = router;
