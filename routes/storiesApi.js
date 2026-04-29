/**
 * Story Library API:
 * POST   /api/stories — create (manual body or transformWithAi + rawText)
 * GET    /api/stories — list (optional ?category=)
 * GET    /api/stories/:id — one story
 * PATCH  /api/stories/:id — update
 * DELETE /api/stories/:id — delete
 * POST   /api/stories/:id/improve — Gemini rewrite from instruction (returns updated story JSON)
 */
const express = require("express");
const mongoose = require("mongoose");
const { GoogleGenerativeAI, SchemaType } = require("@google/generative-ai");
const Story = require("../models/Story");
const Job = require("../models/Job");
const { outputDisciplineBlock } = require("../lib/geminiOutputDiscipline");
const { GEMINI_LANGUAGE_MATCH, storyLibraryLanguageRules } = require("../lib/geminiLanguage");
const { parseGeminiJsonText } = require("../lib/parseGeminiJson");

const STORY_CATEGORIES = Story.STORY_CATEGORIES;
const SOURCE_TYPES = Story.SOURCE_TYPES;
const storyToAPI = Story.storyToAPI;

const router = express.Router();

const MAX_RAW = 24000;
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

function normalizeCategory(raw) {
  const c = String(raw || "")
    .toLowerCase()
    .trim();
  return STORY_CATEGORIES.includes(c) ? c : null;
}

function normalizeSourceType(raw) {
  const s = String(raw || "")
    .toLowerCase()
    .trim();
  return SOURCE_TYPES.includes(s) ? s : null;
}

function clampStr(s, max) {
  const t = typeof s === "string" ? s.trim() : "";
  return t.length > max ? t.slice(0, max) : t;
}

function normalizeBestUsedFor(v) {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 24);
}

function normalizeTags(v) {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 32);
}

const storyTransformFromRawSchema = {
  type: SchemaType.OBJECT,
  properties: {
    title: {
      type: SchemaType.STRING,
      description: "Short interview-ready title (max ~80 chars), same language as source.",
    },
    category: {
      type: SchemaType.STRING,
      description: `Exactly one of: ${STORY_CATEGORIES.join(", ")}`,
    },
    summary: {
      type: SchemaType.STRING,
      description: "One or two sentences: what this story proves. Same language as source.",
    },
    content: {
      type: SchemaType.STRING,
      description:
        "Full spoken-style story (compact but complete), same language as source. No fabricated facts beyond the source.",
    },
    situation: { type: SchemaType.STRING, description: "STAR: situation (optional if folded into content)." },
    task: { type: SchemaType.STRING, description: "STAR: task / goal." },
    action: { type: SchemaType.STRING, description: "STAR: what the candidate did." },
    result: { type: SchemaType.STRING, description: "STAR: measurable or concrete outcome." },
    takeaway: { type: SchemaType.STRING, description: "One sentence lesson or reusable framing." },
    bestUsedFor: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
      description:
        "3–6 example behavioral prompts this story fits (e.g. Tell me about a time you resolved conflict). Same language as source.",
    },
  },
  required: ["title", "category", "summary", "content", "situation", "task", "action", "result", "takeaway", "bestUsedFor"],
};

const storyImproveSchema = {
  type: SchemaType.OBJECT,
  properties: {
    title: { type: SchemaType.STRING, description: "Improved title if needed; else keep meaning." },
    category: { type: SchemaType.STRING, description: `One of: ${STORY_CATEGORIES.join(", ")}` },
    summary: { type: SchemaType.STRING, description: "Updated summary." },
    content: { type: SchemaType.STRING, description: "Updated full story text." },
    situation: { type: SchemaType.STRING },
    task: { type: SchemaType.STRING },
    action: { type: SchemaType.STRING },
    result: { type: SchemaType.STRING },
    takeaway: { type: SchemaType.STRING },
    bestUsedFor: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
      description: "3–6 prompts; may refine wording to match improved angle.",
    },
  },
  required: ["title", "category", "summary", "content", "situation", "task", "action", "result", "takeaway", "bestUsedFor"],
};

async function resolveRelatedJob(userId, jobIdRaw) {
  if (!isNonEmptyString(jobIdRaw) || !mongoose.Types.ObjectId.isValid(String(jobIdRaw).trim())) {
    return { relatedJobId: null, relatedRole: "" };
  }
  const job = await Job.findOne({ _id: jobIdRaw.trim(), userId }).select("company role").lean();
  if (!job) return { relatedJobId: null, relatedRole: "" };
  const relatedRole = [job.company, job.role].filter(Boolean).join(" — ");
  return { relatedJobId: job._id, relatedRole: clampStr(relatedRole, 400) };
}

function mapTransformPayload(parsed, sourceType, sourceId, relatedJobId, relatedRole) {
  const cat = normalizeCategory(parsed.category);
  const finalCat = cat || "impact";
  return {
    title: clampStr(parsed.title, 200) || "Untitled story",
    category: finalCat,
    summary: clampStr(parsed.summary, 2000),
    content: clampStr(parsed.content, 32000),
    situation: clampStr(parsed.situation, 8000),
    task: clampStr(parsed.task, 8000),
    action: clampStr(parsed.action, 8000),
    result: clampStr(parsed.result, 8000),
    takeaway: clampStr(parsed.takeaway, 8000),
    bestUsedFor: normalizeBestUsedFor(parsed.bestUsedFor),
    sourceType,
    sourceId: clampStr(sourceId, 64),
    relatedJobId,
    relatedRole: clampStr(relatedRole, 400),
    tags: [],
  };
}

async function transformRawWithGemini(rawText, opts) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    const err = new Error("GEMINI_UNCONFIGURED");
    err.code = "GEMINI_UNCONFIGURED";
    throw err;
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const generationConfig = {
    responseMimeType: "application/json",
    responseSchema: storyTransformFromRawSchema,
    temperature: 0.35,
    maxOutputTokens: 4096,
  };

  const ctx = [
    GEMINI_LANGUAGE_MATCH,
    "You turn raw resume or interview material into a structured behavioral interview story.",
    "Do not invent employers, dates, metrics, or outcomes not supported by the source. Paraphrase and organize only.",
    "category must be exactly one allowed token (lowercase English word as in schema).",
    "If STAR fields overlap content, keep content as the primary narrative and use STAR lines as concise echoes—no contradiction.",
    "",
    "### Source type",
    opts.sourceType,
    opts.relatedRole ? `### Role context\n${opts.relatedRole}` : "",
    "",
    "### Source material",
    rawText.slice(0, MAX_RAW),
  ]
    .filter(Boolean)
    .join("\n");

  const systemInstruction = [
    outputDisciplineBlock(),
    storyLibraryLanguageRules(),
    "Return JSON matching the schema only. No chain-of-thought or internal reasoning in any field.",
  ].join("\n\n");

  const modelTryOrder = buildGeminiModelTryOrder();
  let result = null;
  let lastErr = null;
  for (const modelName of modelTryOrder) {
    const model = genAI.getGenerativeModel({ model: modelName, generationConfig });
    try {
      result = await model.generateContent({
        contents: [{ role: "user", parts: [{ text: ctx }] }],
        systemInstruction,
      });
      return { parsed: parseGeminiJsonText(result.response.text()), model: modelName };
    } catch (e) {
      lastErr = e;
      if (isRetryableGeminiModelError(e)) {
        console.warn(`stories transform: model ${modelName} retry (${e?.status || e?.message || e})`);
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error("Model unavailable");
}

async function improveStoryWithGemini(storyDoc, instruction) {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    const err = new Error("GEMINI_UNCONFIGURED");
    err.code = "GEMINI_UNCONFIGURED";
    throw err;
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const generationConfig = {
    responseMimeType: "application/json",
    responseSchema: storyImproveSchema,
    temperature: 0.32,
    maxOutputTokens: 4096,
  };

  const snapshot = [
    "### Instruction",
    instruction,
    "",
    "### Current story (JSON fields as plain text blocks)",
    `title: ${storyDoc.title}`,
    `category: ${storyDoc.category}`,
    `summary: ${storyDoc.summary}`,
    `content: ${storyDoc.content}`,
    `situation: ${storyDoc.situation}`,
    `task: ${storyDoc.task}`,
    `action: ${storyDoc.action}`,
    `result: ${storyDoc.result}`,
    `takeaway: ${storyDoc.takeaway}`,
    `bestUsedFor: ${(storyDoc.bestUsedFor || []).join(" | ")}`,
  ].join("\n");

  const userPrompt = [
    GEMINI_LANGUAGE_MATCH,
    "Apply the instruction while preserving factual claims from the current story. Do not invent new employers, metrics, or outcomes.",
    "Output must match the JSON schema; same language as the current story text.",
    snapshot,
  ].join("\n\n");

  const systemInstruction = [
    outputDisciplineBlock(),
    storyLibraryLanguageRules(),
    "Return JSON only. No reasoning, no markdown outside JSON.",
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
      return { parsed: parseGeminiJsonText(result.response.text()), model: modelName };
    } catch (e) {
      lastErr = e;
      if (isRetryableGeminiModelError(e)) {
        console.warn(`stories improve: model ${modelName} retry (${e?.status || e?.message || e})`);
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error("Model unavailable");
}

/**
 * POST /api/stories
 */
router.post("/", async (req, res) => {
  try {
    const userId = req.session.user.id;
    const body = req.body || {};

    if (body.transformWithAi === true || body.transformWithAi === "true") {
      const rawText = isNonEmptyString(body.rawText) ? body.rawText.trim() : "";
      if (!rawText || rawText.length > MAX_RAW) {
        return res.status(400).json({
          error: "Invalid request.",
          details: `rawText is required (max ${MAX_RAW} chars) when transformWithAi is true.`,
        });
      }
      const sourceType = normalizeSourceType(body.sourceType);
      if (!sourceType) {
        return res.status(400).json({
          error: "Invalid request.",
          details: `sourceType must be one of: ${SOURCE_TYPES.join(", ")}.`,
        });
      }
      const sourceId = clampStr(body.sourceId != null ? String(body.sourceId) : "", 64);
      const { relatedJobId, relatedRole } = await resolveRelatedJob(userId, body.relatedJobId);
      const explicitRole = clampStr(body.relatedRole || "", 400);
      const roleHint = (relatedRole || explicitRole).trim();

      try {
        const { parsed, model } = await transformRawWithGemini(rawText, {
          sourceType,
          relatedRole: roleHint,
        });
        const mapped = mapTransformPayload(parsed, sourceType, sourceId, relatedJobId, roleHint);
        const doc = await Story.create({ userId, ...mapped });
        return res.status(201).json({ story: storyToAPI(doc), model });
      } catch (e) {
        if (e && e.code === "GEMINI_UNCONFIGURED") {
          return res.status(503).json({
            error: "AI is not configured.",
            details: "Set GEMINI_API_KEY to create stories from raw text with AI.",
          });
        }
        if (e && (e instanceof SyntaxError || /JSON parse failed/i.test(String(e.message)))) {
          console.error("POST /api/stories (AI) JSON:", e);
          return res.status(502).json({
            error: "Could not transform story.",
            details: "AI returned malformed JSON. Try again.",
          });
        }
        console.error("POST /api/stories (AI):", e);
        return res.status(502).json({
          error: "Could not transform story.",
          details: String(e?.message || e).slice(0, 200),
        });
      }
    }

    const title = clampStr(body.title, 200);
    const category = normalizeCategory(body.category);
    const sourceType = normalizeSourceType(body.sourceType);
    if (!title) {
      return res.status(400).json({ error: "Invalid request.", details: "title is required." });
    }
    if (!category) {
      return res.status(400).json({
        error: "Invalid request.",
        details: `category must be one of: ${STORY_CATEGORIES.join(", ")}.`,
      });
    }
    if (!sourceType) {
      return res.status(400).json({
        error: "Invalid request.",
        details: `sourceType must be one of: ${SOURCE_TYPES.join(", ")}.`,
      });
    }

    const { relatedJobId, relatedRole } = await resolveRelatedJob(userId, body.relatedJobId);
    const rr = relatedRole || clampStr(body.relatedRole || "", 400);

    const doc = await Story.create({
      userId,
      title,
      category,
      summary: clampStr(body.summary, 2000),
      content: clampStr(body.content, 32000),
      situation: clampStr(body.situation, 8000),
      task: clampStr(body.task, 8000),
      action: clampStr(body.action, 8000),
      result: clampStr(body.result, 8000),
      takeaway: clampStr(body.takeaway, 8000),
      bestUsedFor: normalizeBestUsedFor(body.bestUsedFor),
      sourceType,
      sourceId: clampStr(body.sourceId != null ? String(body.sourceId) : "", 64),
      relatedJobId,
      relatedRole: rr,
      tags: normalizeTags(body.tags),
    });

    return res.status(201).json({ story: storyToAPI(doc) });
  } catch (err) {
    if (err && err.name === "ValidationError") {
      const msg = Object.values(err.errors || {})
        .map((x) => x.message)
        .join("; ");
      return res.status(400).json({
        error: "Invalid story data.",
        details: msg || "Validation failed.",
      });
    }
    console.error("POST /api/stories:", err);
    return res.status(500).json({ error: "Could not create story." });
  }
});

/**
 * GET /api/stories
 */
router.get("/", async (req, res) => {
  try {
    const userId = req.session.user.id;
    const q = {};
    const cat = normalizeCategory(req.query.category);
    if (cat) q.category = cat;

    const docs = await Story.find({ userId, ...q }).sort({ updatedAt: -1 }).lean();
    return res.json({ stories: docs.map(storyToAPI) });
  } catch (err) {
    console.error("GET /api/stories:", err);
    return res.status(502).json({ error: "Could not list stories." });
  }
});

/**
 * POST /api/stories/:id/improve — must stay before GET /:id in file for clarity (same param shape).
 */
router.post("/:id/improve", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid request.", details: "Invalid story id." });
    }
    const doc = await Story.findOne({ _id: id, userId: req.session.user.id });
    if (!doc) return res.status(404).json({ error: "Not found." });

    const instruction = isNonEmptyString(req.body?.instruction)
      ? req.body.instruction.trim().slice(0, 2000)
      : "";
    if (!instruction) {
      return res.status(400).json({ error: "Invalid request.", details: "instruction is required." });
    }

    try {
      const { parsed, model } = await improveStoryWithGemini(doc, instruction);
      const cat = normalizeCategory(parsed.category) || doc.category;
      doc.title = clampStr(parsed.title, 200) || doc.title;
      doc.category = cat;
      doc.summary = clampStr(parsed.summary, 2000);
      doc.content = clampStr(parsed.content, 32000);
      doc.situation = clampStr(parsed.situation, 8000);
      doc.task = clampStr(parsed.task, 8000);
      doc.action = clampStr(parsed.action, 8000);
      doc.result = clampStr(parsed.result, 8000);
      doc.takeaway = clampStr(parsed.takeaway, 8000);
      doc.bestUsedFor = normalizeBestUsedFor(parsed.bestUsedFor);
      await doc.save();
      return res.json({ story: storyToAPI(doc), model });
    } catch (e) {
      if (e && e.code === "GEMINI_UNCONFIGURED") {
        return res.status(503).json({
          error: "AI is not configured.",
          details: "Set GEMINI_API_KEY to use Improve with AI.",
        });
      }
      if (e instanceof SyntaxError || /JSON parse failed/i.test(String(e.message))) {
        console.error("POST /api/stories/:id/improve JSON:", e);
        return res.status(502).json({
          error: "Could not improve story.",
          details: "AI returned malformed JSON. Try again.",
        });
      }
      console.error("POST /api/stories/:id/improve:", e);
      return res.status(502).json({
        error: "Could not improve story.",
        details: String(e?.message || e).slice(0, 200),
      });
    }
  } catch (err) {
    console.error("POST /api/stories/:id/improve outer:", err);
    return res.status(500).json({ error: "Could not improve story." });
  }
});

/**
 * GET /api/stories/:id
 */
router.get("/:id", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid request.", details: "Invalid story id." });
    }
    const doc = await Story.findOne({ _id: id, userId: req.session.user.id }).lean();
    if (!doc) return res.status(404).json({ error: "Not found." });
    return res.json({ story: storyToAPI(doc) });
  } catch (err) {
    console.error("GET /api/stories/:id:", err);
    return res.status(502).json({ error: "Could not load story." });
  }
});

/**
 * PATCH /api/stories/:id
 */
router.patch("/:id", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid request.", details: "Invalid story id." });
    }
    const doc = await Story.findOne({ _id: id, userId: req.session.user.id });
    if (!doc) return res.status(404).json({ error: "Not found." });

    const body = req.body || {};
    const patch = {};

    if (body.title !== undefined) patch.title = clampStr(body.title, 200) || doc.title;
    if (body.category !== undefined) {
      const c = normalizeCategory(body.category);
      if (!c) {
        return res.status(400).json({
          error: "Invalid request.",
          details: `category must be one of: ${STORY_CATEGORIES.join(", ")}.`,
        });
      }
      patch.category = c;
    }
    if (body.summary !== undefined) patch.summary = clampStr(body.summary, 2000);
    if (body.content !== undefined) patch.content = clampStr(body.content, 32000);
    if (body.situation !== undefined) patch.situation = clampStr(body.situation, 8000);
    if (body.task !== undefined) patch.task = clampStr(body.task, 8000);
    if (body.action !== undefined) patch.action = clampStr(body.action, 8000);
    if (body.result !== undefined) patch.result = clampStr(body.result, 8000);
    if (body.takeaway !== undefined) patch.takeaway = clampStr(body.takeaway, 8000);
    if (body.bestUsedFor !== undefined) patch.bestUsedFor = normalizeBestUsedFor(body.bestUsedFor);
    if (body.sourceType !== undefined) {
      const s = normalizeSourceType(body.sourceType);
      if (!s) {
        return res.status(400).json({
          error: "Invalid request.",
          details: `sourceType must be one of: ${SOURCE_TYPES.join(", ")}.`,
        });
      }
      patch.sourceType = s;
    }
    if (body.sourceId !== undefined) patch.sourceId = clampStr(body.sourceId, 64);
    if (body.tags !== undefined) patch.tags = normalizeTags(body.tags);

    if (body.relatedJobId !== undefined) {
      if (body.relatedJobId === null || body.relatedJobId === "") {
        patch.relatedJobId = null;
        if (body.relatedRole !== undefined) patch.relatedRole = clampStr(body.relatedRole, 400);
        else patch.relatedRole = "";
      } else {
        const { relatedJobId, relatedRole } = await resolveRelatedJob(req.session.user.id, body.relatedJobId);
        patch.relatedJobId = relatedJobId;
        if (body.relatedRole !== undefined) patch.relatedRole = clampStr(body.relatedRole, 400);
        else patch.relatedRole = relatedRole;
      }
    } else if (body.relatedRole !== undefined) {
      patch.relatedRole = clampStr(body.relatedRole, 400);
    }

    Object.assign(doc, patch);
    await doc.save();
    return res.json({ story: storyToAPI(doc) });
  } catch (err) {
    console.error("PATCH /api/stories/:id:", err);
    return res.status(500).json({ error: "Could not update story." });
  }
});

/**
 * DELETE /api/stories/:id
 */
router.delete("/:id", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid request.", details: "Invalid story id." });
    }
    const r = await Story.deleteOne({ _id: id, userId: req.session.user.id });
    if (r.deletedCount === 0) return res.status(404).json({ error: "Not found." });
    return res.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/stories/:id:", err);
    return res.status(500).json({ error: "Could not delete story." });
  }
});

module.exports = router;
