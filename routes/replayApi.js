/**
 * GET /api/replay/:jobId — post-hoc job insights: tracker status + interview practice stats
 * (deterministic) plus Gemini strings for improvement framing and a what-if suggestion.
 */
const express = require("express");
const mongoose = require("mongoose");
const { GoogleGenerativeAI, SchemaType } = require("@google/generative-ai");
const Job = require("../models/Job");
const InterviewHistory = require("../models/InterviewHistory");
const { outputDisciplineBlock } = require("../lib/geminiOutputDiscipline");
const {
  GEMINI_LANGUAGE_MATCH,
  coachingReplayInsightsLanguageRules,
} = require("../lib/geminiLanguage");
const { parseGeminiJsonText } = require("../lib/parseGeminiJson");

const router = express.Router();

const GEMINI_MODEL_FALLBACKS = ["gemini-2.5-flash-lite", "gemini-2.5-flash", "gemini-3-flash-preview"];

function buildGeminiModelTryOrder() {
  const fromEnv = (process.env.GEMINI_MODEL || "").trim();
  const order = [];
  for (const m of [fromEnv, ...GEMINI_MODEL_FALLBACKS]) {
    if (m && !order.includes(m)) order.push(m);
  }
  return order.length ? order : [...GEMINI_MODEL_FALLBACKS];
}

function isRetryableGeminiModelError(err) {
  const status = typeof err?.status === "number" ? err.status : null;
  if (status === 404 || status === 503) return true;
  const msg = String(err?.message || err);
  return (
    /\[404 Not Found\]|\[503 Service Unavailable\]/i.test(msg) ||
    /not found for API v/i.test(msg) ||
    /currently experiencing/i.test(msg)
  );
}

function roundAverage1(n) {
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 10) / 10;
}

const DIMENSION_LABELS = {
  clarity: "Clarity",
  structure: "Structure",
  impact: "Impact",
  roleAlignment: "Role alignment",
};

const STATUS_LABELS = {
  saved: "Saved",
  applied: "Applied",
  oa: "Online assessment",
  interview: "Interview",
  rejected: "Rejected",
  offer: "Offer",
};

const replayJobCoachingSchema = {
  type: SchemaType.OBJECT,
  properties: {
    reasoningSummary: {
      type: SchemaType.STRING,
      description:
        "Optional. Up to 2 short sentences, same language as JD, on how you weighed the stats. No chain-of-thought.",
    },
    whatCouldBeBetterExplanation: {
      type: SchemaType.STRING,
      description:
        "2–4 sentences in the same language as the job description: focus on the weakest interview dimension when provided; otherwise general prep gaps for this role. Actionable, no invented interview outcomes.",
    },
    whatIfSuggestion: {
      type: SchemaType.STRING,
      description:
        "2–3 sentences in the same language as the job description: one alternative emphasis or habit for the next practice or application touchpoint.",
    },
  },
  required: ["whatCouldBeBetterExplanation", "whatIfSuggestion"],
};

function statusLabel(status) {
  const s = String(status || "").trim();
  return STATUS_LABELS[s] || (s ? s.charAt(0).toUpperCase() + s.slice(1) : "Unknown");
}

/**
 * GET /api/replay/:jobId
 */
router.get("/:jobId", async (req, res) => {
  try {
    const rawId = String(req.params.jobId || "").trim();
    if (!mongoose.Types.ObjectId.isValid(rawId)) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "jobId must be a valid id.",
      });
    }

    const job = await Job.findOne({
      _id: rawId,
      userId: req.session.user.id,
    })
      .select("company role jd status updatedAt")
      .lean();

    if (!job) {
      return res.status(404).json({ error: "Job not found." });
    }

    const rows = await InterviewHistory.find({
      userId: req.session.user.id,
      jobId: job._id,
    })
      .select("clarity structure impact roleAlignment")
      .lean();

    const n = rows.length;
    let averageClarity = null;
    let averageStructure = null;
    let averageImpact = null;
    let averageRoleAlignment = null;
    let weakestDimension = null;
    let weakestDimensionLabel = null;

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
      averageClarity = roundAverage1(sumC / n);
      averageStructure = roundAverage1(sumS / n);
      averageImpact = roundAverage1(sumI / n);
      averageRoleAlignment = roundAverage1(sumR / n);

      const dims = [
        { key: "clarity", value: averageClarity },
        { key: "structure", value: averageStructure },
        { key: "impact", value: averageImpact },
        { key: "roleAlignment", value: averageRoleAlignment },
      ];
      let weakest = dims[0];
      for (const d of dims) {
        if (d.value < weakest.value) weakest = d;
      }
      weakestDimension = weakest.key;
      weakestDimensionLabel = DIMENSION_LABELS[weakest.key] || weakest.key;
    }

    const jobPayload = {
      id: job._id.toString(),
      company: job.company || "",
      role: job.role || "",
      status: job.status || "saved",
      statusLabel: statusLabel(job.status),
    };

    const whatHappened = {
      interviewAttempts: n,
      averageClarity,
      averageStructure,
      averageImpact,
      averageRoleAlignment,
    };

    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return res.json({
        job: jobPayload,
        whatHappened,
        weakestDimension,
        weakestDimensionLabel,
        whatCouldBeBetterExplanation: null,
        whatIfSuggestion: null,
        reasoningSummary: null,
        model: null,
        coachingError: "AI is not configured. Set GEMINI_API_KEY to enable coaching text.",
      });
    }

    const jd = String(job.jd || "").trim();
    const jdBlock =
      jd.length > 0
        ? jd.slice(0, 12000)
        : "(No job description on file—base coaching on pipeline status and interview score summary only.)";

    const statsBlock = [
      `Interview practice attempts (saved evaluations): ${n}`,
      n > 0
        ? [
            `Average clarity (1–7): ${averageClarity}`,
            `Average structure (1–7): ${averageStructure}`,
            `Average impact (1–7): ${averageImpact}`,
            `Average role alignment (1–7): ${averageRoleAlignment}`,
            weakestDimension
              ? `Weakest dimension (lowest average): ${weakestDimensionLabel} (${weakestDimension})`
              : "",
          ]
            .filter(Boolean)
            .join("\n")
        : "No scored practice attempts yet for this job.",
    ].join("\n");

    const genAI = new GoogleGenerativeAI(apiKey);
    const generationConfig = {
      responseMimeType: "application/json",
      responseSchema: replayJobCoachingSchema,
      temperature: 0.32,
      maxOutputTokens: 1024,
    };

    const userPrompt = [
      GEMINI_LANGUAGE_MATCH,
      "Write whatCouldBeBetterExplanation and whatIfSuggestion in the same language as ### Job description (or the role fields if the JD block is a placeholder).",
      "You debrief one tracked job and the candidate's recorded interview practice scores (if any).",
      "Do not invent recruiter feedback, interview outcomes, or offers—only grounded coaching from the data below.",
      "",
      "### Role",
      `Company: ${jobPayload.company}`,
      `Title: ${jobPayload.role}`,
      `Pipeline status: ${jobPayload.statusLabel} (${jobPayload.status})`,
      "",
      "### Interview practice summary",
      statsBlock,
      "",
      "### Job description",
      jdBlock,
    ].join("\n");

    const systemInstruction = [
      outputDisciplineBlock(),
      coachingReplayInsightsLanguageRules(),
      "Return JSON matching the schema exactly.",
      "If there are zero practice attempts, whatCouldBeBetterExplanation should still give concise, JD-aware prep guidance for this role—not apologies for missing data.",
      "If weakest dimension is provided, center the explanation on improving that dimension in stories and delivery.",
    ].join("\n\n");

    const modelTryOrder = buildGeminiModelTryOrder();
    let result = null;
    let modelUsed = null;
    let lastErr = null;

    for (const modelName of modelTryOrder) {
      const model = genAI.getGenerativeModel({ model: modelName, generationConfig });
      try {
        result = await model.generateContent({
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          systemInstruction,
        });
        modelUsed = modelName;
        break;
      } catch (e) {
        lastErr = e;
        if (isRetryableGeminiModelError(e)) {
          console.warn(`GET /api/replay/:jobId model ${modelName} retry (${e?.status || e?.message || e})`);
          continue;
        }
        throw e;
      }
    }

    if (!result) {
      return res.json({
        job: jobPayload,
        whatHappened,
        weakestDimension,
        weakestDimensionLabel,
        whatCouldBeBetterExplanation: null,
        whatIfSuggestion: null,
        reasoningSummary: null,
        model: null,
        coachingError: String(lastErr?.message || lastErr || "Model unavailable").slice(0, 240),
      });
    }

    let parsed;
    try {
      parsed = parseGeminiJsonText(result.response.text());
    } catch (parseErr) {
      console.error("GET /api/replay/:jobId JSON parse:", parseErr);
      return res.json({
        job: jobPayload,
        whatHappened,
        weakestDimension,
        weakestDimensionLabel,
        whatCouldBeBetterExplanation: null,
        whatIfSuggestion: null,
        reasoningSummary: null,
        model: modelUsed,
        coachingError: "Could not parse AI response.",
      });
    }

    const whatCouldBeBetterExplanation =
      typeof parsed.whatCouldBeBetterExplanation === "string"
        ? parsed.whatCouldBeBetterExplanation.trim().slice(0, 2000)
        : "";
    const whatIfSuggestion =
      typeof parsed.whatIfSuggestion === "string" ? parsed.whatIfSuggestion.trim().slice(0, 1600) : "";
    const reasoningSummary =
      typeof parsed.reasoningSummary === "string" ? parsed.reasoningSummary.trim().slice(0, 400) : "";

    return res.json({
      job: jobPayload,
      whatHappened,
      weakestDimension,
      weakestDimensionLabel,
      whatCouldBeBetterExplanation: whatCouldBeBetterExplanation || null,
      whatIfSuggestion: whatIfSuggestion || null,
      reasoningSummary: reasoningSummary || null,
      model: modelUsed,
      coachingError: null,
    });
  } catch (err) {
    console.error("GET /api/replay/:jobId:", err);
    return res.status(502).json({
      error: "Could not load replay insights.",
      details: String(err?.message || err).slice(0, 200),
    });
  }
});

module.exports = router;
