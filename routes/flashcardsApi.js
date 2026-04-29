/**
 * Flashcards API:
 * POST   /api/flashcards — create (manual) or generateFrom: story | interview | replay
 * GET    /api/flashcards — list (?category=&sourceType=&relatedJobId=)
 * PATCH  /api/flashcards/:id
 * DELETE /api/flashcards/:id
 */
const express = require("express");
const mongoose = require("mongoose");
const { GoogleGenerativeAI, SchemaType } = require("@google/generative-ai");
const Flashcard = require("../models/Flashcard");
const Story = require("../models/Story");
const Job = require("../models/Job");
const InterviewHistory = require("../models/InterviewHistory");
const FLASHCARD_CATEGORIES = Flashcard.FLASHCARD_CATEGORIES;
const FLASHCARD_SOURCE_TYPES = Flashcard.FLASHCARD_SOURCE_TYPES;
const flashcardToAPI = Flashcard.flashcardToAPI;
const { outputDisciplineBlock } = require("../lib/geminiOutputDiscipline");
const { GEMINI_LANGUAGE_MATCH, flashcardLanguageRules } = require("../lib/geminiLanguage");
const { parseGeminiJsonText } = require("../lib/parseGeminiJson");

const router = express.Router();

const MAX_MATERIAL = 24000;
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

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function clampStr(s, max) {
  const t = typeof s === "string" ? s.trim() : "";
  return t.length > max ? t.slice(0, max) : t;
}

function normalizeCategory(raw) {
  const c = String(raw || "")
    .toLowerCase()
    .trim();
  return FLASHCARD_CATEGORIES.includes(c) ? c : null;
}

function normalizeTags(v) {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 24);
}

function roundAverage1(n) {
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 10) / 10;
}

const flashcardPairSchema = {
  type: SchemaType.OBJECT,
  properties: {
    front: {
      type: SchemaType.STRING,
      description:
        "One short behavioral-style prompt (≤220 chars ideal), same language as source. No numbering or meta.",
    },
    back: {
      type: SchemaType.STRING,
      description:
        "Concise answer cues the candidate can rehearse (≤900 chars ideal), same language as source. Grounded in provided facts only—no invented employers or metrics.",
    },
    category: {
      type: SchemaType.STRING,
      description: `Exactly one of: ${FLASHCARD_CATEGORIES.join(", ")} — pick the best thematic fit.`,
    },
  },
  required: ["front", "back", "category"],
};

async function resolveJobContext(userId, jobIdRaw) {
  if (!isNonEmptyString(jobIdRaw) || !mongoose.Types.ObjectId.isValid(String(jobIdRaw).trim())) {
    return { relatedJobId: null, relatedRole: "" };
  }
  const job = await Job.findOne({ _id: jobIdRaw.trim(), userId }).select("company role").lean();
  if (!job) return { relatedJobId: null, relatedRole: "" };
  const relatedRole = [job.company, job.role].filter(Boolean).join(" — ");
  return { relatedJobId: job._id, relatedRole: clampStr(relatedRole, 400) };
}

async function generatePairWithGemini(userPrompt, systemExtra) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    const err = new Error("GEMINI_UNCONFIGURED");
    err.code = "GEMINI_UNCONFIGURED";
    throw err;
  }
  const genAI = new GoogleGenerativeAI(apiKey);
  const generationConfig = {
    responseMimeType: "application/json",
    responseSchema: flashcardPairSchema,
    temperature: 0.32,
    maxOutputTokens: 768,
  };
  const systemInstruction = [
    outputDisciplineBlock(),
    flashcardLanguageRules(),
    "Return JSON only. No chain-of-thought, reasoning, or internal notes in any field.",
    systemExtra || "",
  ].join("\n\n");

  const modelTryOrder = buildGeminiModelTryOrder();
  let lastErr = null;
  for (const modelName of modelTryOrder) {
    const model = genAI.getGenerativeModel({ model: modelName, generationConfig });
    try {
      const result = await model.generateContent({
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        systemInstruction,
      });
      const parsed = parseGeminiJsonText(result.response.text());
      const cat = normalizeCategory(parsed.category) || "impact";
      return {
        front: clampStr(parsed.front, 600),
        back: clampStr(parsed.back, 4000),
        category: cat,
        model: modelName,
      };
    } catch (e) {
      lastErr = e;
      if (isRetryableGeminiModelError(e)) {
        console.warn(`flashcards Gemini: model ${modelName} retry (${e?.status || e?.message || e})`);
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error("Model unavailable");
}

function buildStoryMaterial(story) {
  const parts = [
    "### Story title",
    story.title || "",
    "### Summary",
    story.summary || "",
    "### Full narrative",
    story.content || "",
    "### STAR (if present)",
    `Situation: ${story.situation || ""}`,
    `Task: ${story.task || ""}`,
    `Action: ${story.action || ""}`,
    `Result: ${story.result || ""}`,
    `Takeaway: ${story.takeaway || ""}`,
    "### Example prompts this story fits",
    (story.bestUsedFor || []).join("\n"),
  ];
  return parts.join("\n").slice(0, MAX_MATERIAL);
}

async function buildReplayMaterial(userId, jobIdStr) {
  const jid = String(jobIdStr || "").trim();
  if (!mongoose.Types.ObjectId.isValid(jid)) return null;
  const job = await Job.findOne({ _id: jid, userId }).select("company role jd status").lean();
  if (!job) return null;

  const rows = await InterviewHistory.find({ userId, jobId: job._id })
    .select("clarity structure impact roleAlignment")
    .lean();

  const n = rows.length;
  let avC = null;
  let avS = null;
  let avI = null;
  let avR = null;
  let weakestLine = "";
  if (n > 0) {
    let sumC = 0;
    let sumS = 0;
    let sumI = 0;
    let sumRr = 0;
    for (const row of rows) {
      sumC += Number(row.clarity) || 0;
      sumS += Number(row.structure) || 0;
      sumI += Number(row.impact) || 0;
      sumRr += Number(row.roleAlignment) || 0;
    }
    avC = roundAverage1(sumC / n);
    avS = roundAverage1(sumS / n);
    avI = roundAverage1(sumI / n);
    avR = roundAverage1(sumRr / n);
    const dims = [
      { k: "clarity", v: avC },
      { k: "structure", v: avS },
      { k: "impact", v: avI },
      { k: "roleAlignment", v: avR },
    ];
    let w = dims[0];
    for (const d of dims) {
      if (d.v < w.v) w = d;
    }
    weakestLine = `Weakest average dimension (1–7): ${w.k} (${w.v})`;
  }

  const jd = String(job.jd || "").trim().slice(0, 12000);
  const relatedRole = clampStr([job.company, job.role].filter(Boolean).join(" — "), 400);
  const text = [
    "### Job / tracker context",
    `Company: ${job.company || ""}`,
    `Role: ${job.role || ""}`,
    `Pipeline status: ${job.status || ""}`,
    "",
    "### Interview practice summary (this job)",
    `Attempts (saved evaluations): ${n}`,
    n > 0
      ? `Averages — clarity: ${avC}, structure: ${avS}, impact: ${avI}, role alignment: ${avR}\n${weakestLine}`
      : "No saved practice evaluations yet for this job.",
    "",
    "### Job description excerpt",
    jd || "(No JD on file)",
  ].join("\n");

  return { text: text.slice(0, MAX_MATERIAL), relatedJobId: job._id, relatedRole };
}

/**
 * POST /api/flashcards
 */
router.post("/", async (req, res) => {
  try {
    const userId = req.session.user.id;
    const body = req.body || {};
    const gen = body.generateFrom;

    if (gen === "story" && isNonEmptyString(body.storyId)) {
      const sid = body.storyId.trim();
      if (!mongoose.Types.ObjectId.isValid(sid)) {
        return res.status(400).json({ error: "Invalid request.", details: "storyId must be valid." });
      }
      const story = await Story.findOne({ _id: sid, userId }).lean();
      if (!story) return res.status(404).json({ error: "Story not found." });

      const material = buildStoryMaterial(story);
      const userPrompt = [
        GEMINI_LANGUAGE_MATCH,
        "Create exactly ONE interview flashcard: a realistic behavioral-style front (prompt) and a tight back (key talking points) the candidate can rehearse.",
        "Ground the back in the story material below; do not invent employers, dates, or metrics not supported by the text.",
        "",
        material,
      ].join("\n");

      try {
        const pair = await generatePairWithGemini(userPrompt, "Category must best match the story theme.");
        const storyJobRef = story.relatedJobId ? String(story.relatedJobId) : "";
        const { relatedJobId, relatedRole } = await resolveJobContext(userId, storyJobRef);
        const doc = await Flashcard.create({
          userId,
          front: pair.front || "Practice prompt",
          back: pair.back || "Review your story.",
          category: pair.category,
          sourceType: "story",
          sourceId: story._id.toString(),
          relatedJobId,
          relatedRole: relatedRole || clampStr(story.relatedRole || "", 400),
          tags: normalizeTags(body.tags),
        });
        return res.status(201).json({ flashcard: flashcardToAPI(doc), model: pair.model });
      } catch (e) {
        if (e && e.code === "GEMINI_UNCONFIGURED") {
          return res.status(503).json({
            error: "AI is not configured.",
            details: "Set GEMINI_API_KEY to generate flashcards.",
          });
        }
        console.error("POST /api/flashcards (story):", e);
        return res.status(502).json({
          error: "Could not generate flashcard.",
          details: String(e?.message || e).slice(0, 200),
        });
      }
    }

    if (gen === "interview" && isNonEmptyString(body.historyId)) {
      const hid = body.historyId.trim();
      if (!mongoose.Types.ObjectId.isValid(hid)) {
        return res.status(400).json({ error: "Invalid request.", details: "historyId must be valid." });
      }
      const row = await InterviewHistory.findOne({ _id: hid, userId }).populate("jobId", "company role jd").lean();
      if (!row) return res.status(404).json({ error: "Practice session not found." });

      const j = row.jobId;
      const jobLabel =
        j && typeof j === "object" && j.company
          ? `${j.company} — ${j.role || ""}`.trim()
          : "";
      const jdExcerpt =
        j && typeof j === "object" && j.jd ? String(j.jd).trim().slice(0, 8000) : "";

      const material = [
        "### Role context",
        jobLabel,
        "",
        "### Job description excerpt",
        jdExcerpt || "(none)",
        "",
        "### Interview question",
        row.question || "",
        "",
        "### Candidate answer",
        String(row.answer || "").slice(0, 12000),
        "",
        "### Refined answer (coach version)",
        String(row.refinedAnswer || "").slice(0, 8000),
        "",
        "### Short feedback excerpt",
        String(row.feedback || "").slice(0, 4000),
      ]
        .join("\n")
        .slice(0, MAX_MATERIAL);

      const userPrompt = [
        GEMINI_LANGUAGE_MATCH,
        "Create ONE flashcard from this practice session: front = a prompt similar to what an interviewer might ask; back = concise rehearsal bullets grounded in the refined answer and question context.",
        "Do not invent facts beyond what is implied in the candidate answer or refined answer.",
        "",
        material,
      ].join("\n");

      try {
        const pair = await generatePairWithGemini(
          userPrompt,
          "Prefer behavioral phrasing unless the question is clearly technical."
        );
        const jobOid = j && typeof j === "object" && j._id ? j._id : row.jobId;
        const { relatedJobId, relatedRole } = await resolveJobContext(
          userId,
          jobOid && mongoose.Types.ObjectId.isValid(String(jobOid)) ? String(jobOid) : ""
        );
        const doc = await Flashcard.create({
          userId,
          front: pair.front || "Practice prompt",
          back: pair.back || "Review your answer.",
          category: pair.category,
          sourceType: "interview",
          sourceId: row._id.toString(),
          relatedJobId,
          relatedRole: relatedRole || clampStr(jobLabel, 400),
          tags: normalizeTags(body.tags),
        });
        return res.status(201).json({ flashcard: flashcardToAPI(doc), model: pair.model });
      } catch (e) {
        if (e && e.code === "GEMINI_UNCONFIGURED") {
          return res.status(503).json({
            error: "AI is not configured.",
            details: "Set GEMINI_API_KEY to generate flashcards.",
          });
        }
        console.error("POST /api/flashcards (interview):", e);
        return res.status(502).json({
          error: "Could not generate flashcard.",
          details: String(e?.message || e).slice(0, 200),
        });
      }
    }

    if (gen === "replay" && isNonEmptyString(body.jobId)) {
      const ctx = await buildReplayMaterial(userId, body.jobId);
      if (!ctx) return res.status(404).json({ error: "Job not found." });

      const userPrompt = [
        GEMINI_LANGUAGE_MATCH,
        "Create ONE flashcard to help the candidate rehearse a weakness or theme suggested by the job context and interview practice stats below.",
        "If there are no practice attempts yet, base the card on JD themes and realistic prep (no fake user outcomes).",
        "",
        ctx.text,
      ].join("\n");

      try {
        const pair = await generatePairWithGemini(userPrompt, "Category should match the main prep theme.");
        const doc = await Flashcard.create({
          userId,
          front: pair.front || "Prep check",
          back: pair.back || "Review JD and practice.",
          category: pair.category,
          sourceType: "replay",
          sourceId: String(body.jobId).trim(),
          relatedJobId: ctx.relatedJobId,
          relatedRole: ctx.relatedRole,
          tags: normalizeTags(body.tags),
        });
        return res.status(201).json({ flashcard: flashcardToAPI(doc), model: pair.model });
      } catch (e) {
        if (e && e.code === "GEMINI_UNCONFIGURED") {
          return res.status(503).json({
            error: "AI is not configured.",
            details: "Set GEMINI_API_KEY to generate flashcards.",
          });
        }
        console.error("POST /api/flashcards (replay):", e);
        return res.status(502).json({
          error: "Could not generate flashcard.",
          details: String(e?.message || e).slice(0, 200),
        });
      }
    }

    /* --- manual create --- */
    const front = clampStr(body.front, 600);
    const back = clampStr(body.back, 4000);
    const category = normalizeCategory(body.category) || "impact";
    const sourceType = String(body.sourceType || "").trim();
    if (!FLASHCARD_SOURCE_TYPES.includes(sourceType)) {
      return res.status(400).json({
        error: "Invalid request.",
        details: `sourceType must be one of: ${FLASHCARD_SOURCE_TYPES.join(", ")}.`,
      });
    }
    if (!front || !back) {
      return res.status(400).json({ error: "Invalid request.", details: "front and back are required." });
    }

    const { relatedJobId, relatedRole } = await resolveJobContext(userId, body.relatedJobId);
    const rr = relatedRole || clampStr(body.relatedRole || "", 400);

    const doc = await Flashcard.create({
      userId,
      front,
      back,
      category,
      sourceType,
      sourceId: clampStr(body.sourceId != null ? String(body.sourceId) : "", 64),
      relatedJobId,
      relatedRole: rr,
      tags: normalizeTags(body.tags),
    });
    return res.status(201).json({ flashcard: flashcardToAPI(doc) });
  } catch (err) {
    console.error("POST /api/flashcards:", err);
    return res.status(500).json({ error: "Could not create flashcard." });
  }
});

/**
 * GET /api/flashcards
 */
router.get("/", async (req, res) => {
  try {
    const userId = req.session.user.id;
    const q = {};
    const cat = normalizeCategory(req.query.category);
    if (cat) q.category = cat;
    const st = String(req.query.sourceType || "").trim();
    if (st && FLASHCARD_SOURCE_TYPES.includes(st)) q.sourceType = st;
    const jid = String(req.query.relatedJobId || "").trim();
    if (jid && mongoose.Types.ObjectId.isValid(jid)) q.relatedJobId = jid;

    const docs = await Flashcard.find({ userId, ...q }).sort({ updatedAt: -1 }).limit(500).lean();
    return res.json({ flashcards: docs.map(flashcardToAPI) });
  } catch (err) {
    console.error("GET /api/flashcards:", err);
    return res.status(502).json({ error: "Could not list flashcards." });
  }
});

/**
 * PATCH /api/flashcards/:id
 * Unused by the current product UI (flashcard deck only lists, generates, and deletes). Kept for API completeness.
 */
router.patch("/:id", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid request.", details: "Invalid id." });
    }
    const doc = await Flashcard.findOne({ _id: id, userId: req.session.user.id });
    if (!doc) return res.status(404).json({ error: "Not found." });

    const body = req.body || {};
    if (body.front !== undefined) doc.front = clampStr(body.front, 600) || doc.front;
    if (body.back !== undefined) doc.back = clampStr(body.back, 4000) || doc.back;
    if (body.category !== undefined) {
      const c = normalizeCategory(body.category);
      if (!c) {
        return res.status(400).json({
          error: "Invalid request.",
          details: `category must be one of: ${FLASHCARD_CATEGORIES.join(", ")}.`,
        });
      }
      doc.category = c;
    }
    if (body.sourceType !== undefined) {
      const s = String(body.sourceType || "").trim();
      if (!FLASHCARD_SOURCE_TYPES.includes(s)) {
        return res.status(400).json({
          error: "Invalid request.",
          details: `sourceType must be one of: ${FLASHCARD_SOURCE_TYPES.join(", ")}.`,
        });
      }
      doc.sourceType = s;
    }
    if (body.sourceId !== undefined) doc.sourceId = clampStr(body.sourceId, 64);
    if (body.tags !== undefined) doc.tags = normalizeTags(body.tags);

    if (body.relatedJobId !== undefined) {
      if (body.relatedJobId === null || body.relatedJobId === "") {
        doc.relatedJobId = null;
        if (body.relatedRole !== undefined) doc.relatedRole = clampStr(body.relatedRole, 400);
        else doc.relatedRole = "";
      } else {
        const { relatedJobId, relatedRole } = await resolveJobContext(req.session.user.id, body.relatedJobId);
        doc.relatedJobId = relatedJobId;
        if (body.relatedRole !== undefined) doc.relatedRole = clampStr(body.relatedRole, 400);
        else doc.relatedRole = relatedRole;
      }
    } else if (body.relatedRole !== undefined) {
      doc.relatedRole = clampStr(body.relatedRole, 400);
    }

    await doc.save();
    return res.json({ flashcard: flashcardToAPI(doc) });
  } catch (err) {
    console.error("PATCH /api/flashcards/:id:", err);
    return res.status(500).json({ error: "Could not update flashcard." });
  }
});

/**
 * DELETE /api/flashcards/:id
 */
router.delete("/:id", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid request.", details: "Invalid id." });
    }
    const r = await Flashcard.deleteOne({ _id: id, userId: req.session.user.id });
    if (r.deletedCount === 0) return res.status(404).json({ error: "Not found." });
    return res.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/flashcards/:id:", err);
    return res.status(500).json({ error: "Could not delete flashcard." });
  }
});

module.exports = router;
