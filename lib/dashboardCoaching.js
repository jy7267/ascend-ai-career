/**
 * Dashboard coaching copy from real Job + InterviewHistory data (same rules as GET /api/interview/summary).
 */
const mongoose = require("mongoose");
const Job = require("../models/Job");
const InterviewHistory = require("../models/InterviewHistory");

const DIMENSION_LABELS = {
  clarity: "Clarity",
  structure: "Structure",
  impact: "Impact",
  roleAlignment: "Role alignment",
};

function roundAverage1(n) {
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 10) / 10;
}

function jobLabel(j) {
  if (!j) return "";
  const c = j.company != null ? String(j.company).trim() : "";
  const r = j.role != null ? String(j.role).trim() : "";
  return [c, r].filter(Boolean).join(" — ") || "Saved role";
}

/**
 * @param {string} userId — session user id string
 * @param {{ hasResume: boolean }} opts
 * @returns {Promise<{
 *   practiceIdeas: { text: string }[],
 *   practiceIdeasEmpty: string | null,
 *   nextStep: { title: string, body: string, primaryLabel: string, primaryHref: string, secondaryLabel?: string, secondaryHref?: string } | null,
 *   nextStepEmpty: string | null,
 *   stats: { trackedJobs: number, attempts: number } | null,
 * }>}
 */
async function getDashboardCoaching(userId, opts) {
  const hasResume = !!opts?.hasResume;
  const idStr = String(userId || "").trim();
  if (!mongoose.Types.ObjectId.isValid(idStr)) {
    throw new Error("Invalid user id for dashboard coaching.");
  }
  const oid = new mongoose.Types.ObjectId(idStr);

  const jobs = await Job.find({ userId: oid }).sort({ updatedAt: -1 }).lean();
  if (!jobs.length) {
    return {
      practiceIdeas: [],
      practiceIdeasEmpty:
        "Add at least one job on the Jobs page. Then you will see practice ideas based on your tracker and interview scores.",
      nextStep: {
        title: "Track a role",
        body: "Add a company, title, and job description so interview practice and resume tailoring stay aligned with a real role.",
        primaryLabel: "Go to Jobs",
        primaryHref: "/jobs",
      },
      nextStepEmpty: null,
      stats: null,
    };
  }

  const validJobIds = jobs.map((j) => j._id);
  const rows = await InterviewHistory.find({
    userId: oid,
    jobId: { $in: validJobIds },
  })
    .select("clarity structure impact roleAlignment jobId")
    .lean();

  const n = rows.length;
  let weakestKey = null;
  let weakestLabel = null;
  let avgRoleAlignment = null;

  if (n > 0) {
    let sumC = 0;
    let sumS = 0;
    let sumI = 0;
    let sumR = 0;
    for (const row of rows) {
      sumC += Number(row.clarity) || 0;
      sumS += Number(row.structure) || 0;
      sumI += Number(row.impact) || 0;
      sumR += Number(row.roleAlignment) || 0;
    }
    const averageClarity = roundAverage1(sumC / n);
    const averageStructure = roundAverage1(sumS / n);
    const averageImpact = roundAverage1(sumI / n);
    avgRoleAlignment = roundAverage1(sumR / n);

    const dims = [
      { key: "clarity", value: averageClarity },
      { key: "structure", value: averageStructure },
      { key: "impact", value: averageImpact },
      { key: "roleAlignment", value: averageRoleAlignment },
    ];
    let weakest = dims[0];
    for (const d of dims) {
      if (d.value != null && weakest.value != null && d.value < weakest.value) weakest = d;
    }
    weakestKey = weakest.key;
    weakestLabel = DIMENSION_LABELS[weakest.key] || weakest.key;
  }

  /** Per-job aggregates (mirrors replay-style per-job breakdown). */
  const byJobAgg = new Map();
  for (const row of rows) {
    const jid = row.jobId ? String(row.jobId) : "";
    if (!jid) continue;
    if (!byJobAgg.has(jid)) {
      byJobAgg.set(jid, { n: 0, sumC: 0, sumS: 0, sumI: 0, sumR: 0 });
    }
    const b = byJobAgg.get(jid);
    b.n += 1;
    b.sumC += Number(row.clarity) || 0;
    b.sumS += Number(row.structure) || 0;
    b.sumI += Number(row.impact) || 0;
    b.sumR += Number(row.roleAlignment) || 0;
  }
  function avgForJob(jid, dimKey) {
    const b = byJobAgg.get(jid);
    if (!b || b.n < 1) return null;
    const sum =
      dimKey === "clarity"
        ? b.sumC
        : dimKey === "structure"
          ? b.sumS
          : dimKey === "impact"
            ? b.sumI
            : b.sumR;
    return roundAverage1(sum / b.n);
  }
  function worstJobDocForDimension(dimKey) {
    let worstJid = null;
    let worstVal = Infinity;
    for (const jid of byJobAgg.keys()) {
      const av = avgForJob(jid, dimKey);
      if (av == null || !Number.isFinite(av)) continue;
      if (av < worstVal) {
        worstVal = av;
        worstJid = jid;
      }
    }
    return worstJid ? jobs.find((j) => String(j._id) === worstJid) : null;
  }
  const jobForWeakestDim = n > 0 && weakestKey ? worstJobDocForDimension(weakestKey) : null;
  const weakestRoleAlignJobDoc = n > 0 ? worstJobDocForDimension("roleAlignment") : null;

  const jobsInterviewStage = jobs.filter((j) => j.status === "interview");

  const ideas = [];
  const pushIdea = (text) => {
    const t = String(text || "").trim();
    if (!t) return;
    if (ideas.some((x) => x.text === t)) return;
    if (ideas.length >= 4) return;
    ideas.push({ text: t });
  };

  if (n > 0 && weakestLabel) {
    pushIdea(`Strengthen ${weakestLabel.toLowerCase()} in your next practice answer`);
  }
  if (typeof avgRoleAlignment === "number" && avgRoleAlignment < 5 && n > 0) {
    pushIdea("Add examples that map clearly to the target role (role alignment)");
  }
  if (jobsInterviewStage.length > 0) {
    const j = jobsInterviewStage[0];
    pushIdea(`Tailor your resume for ${jobLabel(j)} — currently in Interview stage`);
  }
  if (weakestRoleAlignJobDoc && n > 1) {
    pushIdea(`Review role fit on ${jobLabel(weakestRoleAlignJobDoc)} (lowest role-alignment scores there)`);
  }
  if (n === 0) {
    pushIdea(`Start with one practice question for ${jobLabel(jobs[0])}`);
  }
  const nApplied = jobs.filter((j) => j.status === "applied").length;
  if (nApplied >= 2) {
    pushIdea(`You have ${nApplied} roles in Applied — log outcomes after each touchpoint`);
  }

  const practiceIdeasEmpty =
    ideas.length > 0
      ? null
      : "Run interview practice and save scored attempts to see ideas based on your weakest scoring area.";

  /** --- Next step (single primary CTA) --- */
  let nextStep = null;

  if (!hasResume) {
    nextStep = {
      title: "Save your resume draft",
      body: "A saved resume lets you tailor bullets to specific jobs and run JD analysis on the Resume page.",
      primaryLabel: "Open Resume",
      primaryHref: "/resume",
    };
  } else if (jobsInterviewStage.length > 0 && hasResume) {
    const j = jobsInterviewStage[0];
    nextStep = {
      title: "Tailor your resume for a role in Interview stage",
      body: `You have ${jobsInterviewStage.length} role${
        jobsInterviewStage.length === 1 ? "" : "s"
      } marked Interview. Align bullets and stories with the JD for ${jobLabel(j)}.`,
      primaryLabel: "Tailor resume",
      primaryHref: `/resume?job=${encodeURIComponent(j._id.toString())}`,
      secondaryLabel: "Interview practice",
      secondaryHref: `/interview?job=${encodeURIComponent(j._id.toString())}`,
    };
  } else if (n === 0) {
    nextStep = {
      title: "Start interview practice",
      body: `You have ${jobs.length} job${jobs.length === 1 ? "" : "s"} on your tracker but no scored practice runs yet. Submit an answer to get feedback and benchmarks.`,
      primaryLabel: "Practice interview",
      primaryHref: `/interview?job=${encodeURIComponent(jobs[0]._id.toString())}`,
      secondaryLabel: "Browse jobs",
      secondaryHref: "/jobs",
    };
  } else if (weakestKey === "impact" && n > 0) {
    nextStep = {
      title: "Practice impact-focused interview answers",
      body: `Across ${n} scored attempts, Impact is your lowest average dimension. Lead with measurable outcomes your interviewer can verify.`,
      primaryLabel: "Practice interview",
      primaryHref: jobForWeakestDim
        ? `/interview?job=${encodeURIComponent(jobForWeakestDim._id.toString())}`
        : "/interview",
      secondaryLabel: "Replay & insights",
      secondaryHref: jobForWeakestDim
        ? `/replay?job=${encodeURIComponent(jobForWeakestDim._id.toString())}`
        : "/replay",
    };
  } else if (weakestKey === "roleAlignment" && n > 0) {
    nextStep = {
      title: "Add practice that stresses role alignment",
      body: `Your lowest average score is ${weakestLabel} (${n} attempts). Map your examples to this role’s stack, users, and outcomes.`,
      primaryLabel: "Practice interview",
      primaryHref: jobForWeakestDim
        ? `/interview?job=${encodeURIComponent(jobForWeakestDim._id.toString())}`
        : "/interview",
      secondaryLabel: "Replay & insights",
      secondaryHref: jobForWeakestDim
        ? `/replay?job=${encodeURIComponent(jobForWeakestDim._id.toString())}`
        : "/replay",
    };
  } else if (weakestLabel && n > 0) {
    nextStep = {
      title: `Focus your next session on ${weakestLabel}`,
      body: `Across ${n} saved practice runs, ${weakestLabel} is your weakest area on average. One focused rep beats unfocused volume.`,
      primaryLabel: "Practice interview",
      primaryHref: jobForWeakestDim
        ? `/interview?job=${encodeURIComponent(jobForWeakestDim._id.toString())}`
        : "/interview",
      secondaryLabel: "Preparation hub",
      secondaryHref: "/preparation",
    };
  } else {
    nextStep = {
      title: "Review patterns in Replay",
      body: "You have practice data. Compare tracker status with scores per job to decide your next move.",
      primaryLabel: "Open Replay",
      primaryHref: "/replay",
      secondaryLabel: "Stories & flashcards",
      secondaryHref: "/preparation",
    };
  }

  return {
    practiceIdeas: ideas,
    practiceIdeasEmpty,
    nextStep,
    nextStepEmpty: null,
    stats: { trackedJobs: jobs.length, attempts: n },
  };
}

module.exports = { getDashboardCoaching };
