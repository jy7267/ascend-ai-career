/**
 * Shared dashboard payload: job stats, profile (resume draft + target roles), coaching.
 * Used by SSR (GET /dashboard) and JSON API (GET /api/dashboard/data) so the UI stays consistent.
 */
const mongoose = require("mongoose");
const Job = require("../models/Job");
const User = require("../models/User");
const { getDashboardCoaching } = require("./dashboardCoaching");

const emptyJobStats = { total: 0, saved: 0, applied: 0, oa: 0, interview: 0, rejected: 0, offer: 0 };

/**
 * Job aggregate counts for the dashboard Job search summary card.
 */
function jobStatsForUser(userId) {
  return Job.aggregate([
    { $match: { userId: new mongoose.Types.ObjectId(userId) } },
    {
      $facet: {
        total: [{ $count: "n" }],
        byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
      },
    },
  ]).then((result) => {
    const row = result[0] || { total: [], byStatus: [] };
    const total = row.total[0]?.n ?? 0;
    const counts = Object.fromEntries((row.byStatus || []).map((x) => [x._id, x.count]));
    const pick = (s) => counts[s] ?? 0;
    return {
      total,
      saved: pick("saved"),
      applied: pick("applied"),
      oa: pick("oa"),
      interview: pick("interview"),
      rejected: pick("rejected"),
      offer: pick("offer"),
    };
  });
}

/**
 * Whether the user has a saved resume draft.
 * Source of truth: non-empty trimmed text in User.savedResumeText (written by PUT /api/resume/draft).
 * The hasResume boolean is updated in the same write; if true, we trust it when text is unexpectedly empty (legacy/sync edge cases).
 */
function resolveHasResumeDraft(userDoc) {
  if (!userDoc) return false;
  const raw = userDoc.savedResumeText;
  const text = typeof raw === "string" ? raw : "";
  if (text.trim().length > 0) return true;
  return userDoc.hasResume === true;
}

function friendlyEmptyCoaching() {
  return {
    practiceIdeas: [],
    practiceIdeasEmpty:
      "Track jobs, save scored interview practice, and keep your resume draft on the Resume page to unlock personalized ideas.",
    nextStep: {
      title: "Build your job search loop",
      body: "Add roles on Jobs, save your resume draft on Resume, then run interview practice—your next steps will reflect real activity.",
      primaryLabel: "Go to Jobs",
      primaryHref: "/jobs",
      secondaryLabel: "Resume",
      secondaryHref: "/resume",
    },
    nextStepEmpty: null,
    stats: null,
  };
}

/**
 * @returns {Promise<{ profile: object, jobStats: object, coaching: object }>}
 */
async function getDashboardBundleForUser(userId) {
  const uid = String(userId || "").trim();
  if (!mongoose.Types.ObjectId.isValid(uid)) {
    return {
      profile: {
        targetRoles: "",
        hasResume: false,
        resumeUpdatedAt: null,
      },
      jobStats: { ...emptyJobStats },
      coaching: friendlyEmptyCoaching(),
    };
  }

  let stats = { ...emptyJobStats };
  try {
    stats = await jobStatsForUser(uid);
  } catch (e) {
    console.error("dashboard jobStatsForUser:", e);
  }

  let userDoc = null;
  try {
    userDoc = await User.findById(uid).select("targetRoles savedResumeText hasResume updatedAt").lean();
  } catch (e) {
    console.error("dashboard User.findById:", e);
  }

  const hasResume = resolveHasResumeDraft(userDoc);
  const profile = {
    targetRoles: typeof userDoc?.targetRoles === "string" ? userDoc.targetRoles : "",
    hasResume,
    resumeUpdatedAt: userDoc?.updatedAt ? new Date(userDoc.updatedAt).toISOString() : null,
  };

  let coaching = friendlyEmptyCoaching();
  try {
    coaching = await getDashboardCoaching(uid, { hasResume });
  } catch (e) {
    console.error("dashboard getDashboardCoaching:", e);
  }

  return { profile, jobStats: stats, coaching };
}

module.exports = {
  emptyJobStats,
  jobStatsForUser,
  resolveHasResumeDraft,
  getDashboardBundleForUser,
  friendlyEmptyCoaching,
};
