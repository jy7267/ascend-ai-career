/**
 * Resume AI endpoints (Gemini).
 * POST /api/resume/suggest — tailored suggestions using the saved job's JD.
 * GET/PUT /api/resume/draft — persist resume text on the User document.
 * GET /api/resume/download — stream saved resume as a PDF (pdfkit).
 * POST /api/resume/extract-text — multipart file → plain text (.txt / .md / .pdf / .doc / .docx).
 * POST /api/resume/parse-structure — resume plain text → structured JSON for the workspace UI.
 * POST /api/resume/ai-rewrite — Gemini: polish full resume or a snippet (field / bullet block).
 * Shared internal-reasoning discipline: lib/geminiOutputDiscipline.js (no chain-of-thought in user-visible fields).
 *
 * Requires GEMINI_API_KEY for /suggest, /parse-structure, and /ai-rewrite.
 */
const express = require("express");
const mongoose = require("mongoose");
const multer = require("multer");
const { PDFParse } = require("pdf-parse");
const WordExtractor = require("word-extractor");
const { GoogleGenerativeAI, SchemaType } = require("@google/generative-ai");
const Job = require("../models/Job");
const User = require("../models/User");
const { outputDisciplineBlock } = require("../lib/geminiOutputDiscipline");
const {
  GEMINI_LANGUAGE_MATCH,
  resumeParseStructureLanguageRules,
  resumeAiRewriteLanguageRules,
  resumeSuggestLanguageRules,
} = require("../lib/geminiLanguage");
const { pipeResumePdf } = require("../lib/resumePdf");
const {
  computeTailorScores,
  scoreKeywordMatch,
  scoreImpactEvidence,
  scoreClarityStructure,
} = require("../lib/resumeTailorScore");
const { parseGeminiJsonText } = require("../lib/parseGeminiJson");

const router = express.Router();

/** Shared parser for legacy .doc and .docx (buffer supported). */
const wordResumeExtractor = new WordExtractor();

/** Max resume paste size to limit token usage and abuse. */
const MAX_RESUME_CHARS = 48000;

/** Max upload size for resume file extraction. */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

function resumeFileExtLower(filename) {
  const m = String(filename || "")
    .toLowerCase()
    .match(/\.([a-z0-9]+)$/);
  return m ? m[1] : "";
}

function resumeUploadFileFilter(req, file, cb) {
  const name = String(file.originalname || "").toLowerCase();
  const mime = String(file.mimetype || "").toLowerCase();
  const ext = resumeFileExtLower(file.originalname);
  if (ext === "pdf" || mime === "application/pdf") {
    return cb(null, true);
  }
  if (ext === "doc" || ext === "docx") {
    return cb(null, true);
  }
  if (
    mime === "application/msword" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return cb(null, true);
  }
  if (["txt", "md", "markdown"].includes(ext)) {
    if (!mime || mime.startsWith("text/") || mime === "application/octet-stream") {
      return cb(null, true);
    }
  }
  return cb(new Error("Upload a .txt, .md, .pdf, .doc, or .docx file."));
}

const uploadResumeFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES },
  fileFilter: resumeUploadFileFilter,
});

/** Gemini: plain resume text → workspace structure (IDs added on client). */
const resumeParseEducationItem = {
  type: SchemaType.OBJECT,
  properties: {
    school: { type: SchemaType.STRING, description: "Institution name; copy exact wording from the resume when possible." },
    degree: { type: SchemaType.STRING, description: "Degree, major, or program line as written (minimal paraphrase only)." },
    dates: { type: SchemaType.STRING, description: "Dates or graduation year exactly as written." },
    notes: { type: SchemaType.STRING, description: "GPA, honors, relevant coursework; empty string if none." },
  },
  required: ["school", "degree", "dates", "notes"],
};

const resumeParseExperienceItem = {
  type: SchemaType.OBJECT,
  properties: {
    company: { type: SchemaType.STRING, description: "Employer name; exact or near-exact text from the resume." },
    role: { type: SchemaType.STRING, description: "Job title as written; do not invent a title." },
    dates: { type: SchemaType.STRING, description: "Tenure or date range as written on that line." },
    bullets: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
      description:
        "Bullet lines copied or lightly trimmed from the resume (no leading -, *, •, or numbering). Do not invent metrics. Empty array only if the role truly has no bullet lines.",
    },
  },
  required: ["company", "role", "dates", "bullets"],
};

const resumeParseProjectItem = {
  type: SchemaType.OBJECT,
  properties: {
    name: { type: SchemaType.STRING },
    summary: { type: SchemaType.STRING, description: "One or two lines; empty string if only bullets." },
    bullets: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
    },
  },
  required: ["name", "summary", "bullets"],
};

const resumeParseStructureSchema = {
  type: SchemaType.OBJECT,
  properties: {
    contact: {
      type: SchemaType.OBJECT,
      properties: {
        firstName: { type: SchemaType.STRING },
        lastName: { type: SchemaType.STRING },
        email: { type: SchemaType.STRING },
        phone: { type: SchemaType.STRING },
      },
      required: ["firstName", "lastName", "email", "phone"],
    },
    education: {
      type: SchemaType.ARRAY,
      items: resumeParseEducationItem,
      description: "Education blocks in the same order as the resume; empty array if no education section.",
    },
    skills: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
      description: "Up to 40 concise skills, tools, frameworks, or domains mentioned.",
    },
    projects: {
      type: SchemaType.ARRAY,
      items: resumeParseProjectItem,
      description: "Side projects; empty array if none.",
    },
    experience: {
      type: SchemaType.ARRAY,
      items: resumeParseExperienceItem,
      description:
        "Paid employment only (map Work history / Professional experience / Employment here). One entry per distinct employer+title combo. Newest first when the resume is reverse-chronological.",
    },
  },
  required: ["contact", "education", "skills", "projects", "experience"],
};

/** Gemini: single string rewrite (full resume or a short snippet). */
const aiRewriteResponseSchema = {
  type: SchemaType.OBJECT,
  properties: {
    revisedText: {
      type: SchemaType.STRING,
      description:
        "Improved text only, in the same language as the input text. May include newlines. No markdown code fences or commentary outside the string content.",
    },
    editorNote: {
      type: SchemaType.STRING,
      description:
        "Optional. One or two short sentences in the same language as the input text (tone, clarity, structure). No step-by-step reasoning.",
    },
  },
  required: ["revisedText"],
};

const QUANT_RE =
  /\d+%|\$\s*[\d,.]+|[\d,]+\s*(?:k|m|b|million|billion|thousand)\b|\b\d{1,3}(?:,\d{3})+\b|\d+\s*(?:\+|x)\b/gi;

function uniqueLowerTokensFromText(s) {
  const out = [];
  const seen = new Set();
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9#+\s]/gi, " ")
    .split(/\s+/)
    .forEach((w) => {
      const t = w.trim();
      if (!t || t.length < 3 || seen.has(t)) return;
      seen.add(t);
      out.push(t);
    });
  return out;
}

function extractQuantifiedTokens(s) {
  const t = String(s || "");
  const m = t.match(QUANT_RE) || [];
  return [...new Set(m.map((x) => x.trim()).filter(Boolean))];
}

function coveragePct(sourceTokens, targetText) {
  const arr = Array.isArray(sourceTokens) ? sourceTokens : [];
  if (!arr.length) return 100;
  const hay = String(targetText || "").toLowerCase();
  let hit = 0;
  for (const tok of arr) {
    if (hay.includes(String(tok || "").toLowerCase())) hit += 1;
  }
  return Math.round((hit / arr.length) * 100);
}

/**
 * Proxy role-alignment check for rewrite validation (lightweight, deterministic).
 * Uses role/company terms, top JD tokens, matched skills, and missing-emphasis terms.
 */
function scoreRewriteRoleAlignmentProxy({ jobRole, jobCompany, jd, matchedSkills, missingEmphasis, text }) {
  const resumeText = String(text || "");
  const roleTokens = uniqueLowerTokensFromText([jobRole, jobCompany].filter(Boolean).join(" "));
  const jdTokens = uniqueLowerTokensFromText(jd).slice(0, 50);
  const matched = (Array.isArray(matchedSkills) ? matchedSkills : []).flatMap((s) => uniqueLowerTokensFromText(s)).slice(0, 40);
  const missing = uniqueLowerTokensFromText(missingEmphasis).slice(0, 30);

  const roleHit = coveragePct(roleTokens, resumeText);
  const jdHit = coveragePct(jdTokens, resumeText);
  const matchedHit = coveragePct(matched, resumeText);
  const missingHit = coveragePct(missing, resumeText);

  // Missing-emphasis coverage matters, but with the smallest weight.
  const blended = 0.35 * roleHit + 0.3 * jdHit + 0.25 * matchedHit + 0.1 * missingHit;
  return Math.max(0, Math.min(100, Math.round(blended)));
}

/**
 * One JD requirement vs resume evidence (structured output).
 */
const requirementFitItemSchema = {
  type: SchemaType.OBJECT,
  properties: {
    requirement: {
      type: SchemaType.STRING,
      description:
        "One concrete JD ask (tool, domain, years, certification, responsibility), phrased in the same language as the candidate resume. Wording should reflect THIS job posting, not generic advice.",
    },
    fit: {
      type: SchemaType.STRING,
      description:
        "Exactly one of: strong | partial | missing. STRICT: strong only if the resume states explicit proof (tool name, responsibility, metric, title, or project) that directly satisfies the requirement. If wording is generic, overlapping, or implied → partial. If not stated → missing.",
    },
    evidence: {
      type: SchemaType.STRING,
      description:
        "Same language as the candidate resume. For strong: cite concrete resume proof (paraphrase ≤20 words of resume content is ideal). For partial: say why proof is weak/vague. For missing: name what the resume lacks; never invent facts.",
    },
  },
  required: ["requirement", "fit", "evidence"],
};

/**
 * JSON schema for Gemini structured output (matches API response + resume UI).
 */
const suggestionResponseSchema = {
  type: SchemaType.OBJECT,
  properties: {
    jobSummary: {
      type: SchemaType.STRING,
      description:
        "2–4 sentences in the same language as the candidate resume: what this role is about, grounded in the JD (company + title context).",
    },
    compatibilityExplanation: {
      type: SchemaType.STRING,
      description:
        "2–4 sentences in the same language as the candidate resume: strongest resume ↔ JD matches, then the biggest gaps or weak spots. Do not state a single numeric compatibility score (scoring is computed separately from your rows). No generic praise.",
    },
    jdKeyRequirements: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
      description:
        "4–10 bullets in the same language as the candidate resume: the most important concrete requirements or themes from the JD (paraphrased if needed). Must be traceable to the JD text.",
    },
    requirementFit: {
      type: SchemaType.ARRAY,
      items: requirementFitItemSchema,
      description:
        "6–14 rows: cover the top JD requirements. Each row maps one requirement to resume proof or a gap. fit must be strong, partial, or missing only.",
    },
    missingEmphasis: {
      type: SchemaType.STRING,
      description:
        "Same language as the candidate resume. Prioritized gaps: what to add, quantify, or reword on the resume to close missing/partial JD fit.",
    },
    revisedBullets: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
      description:
        "4–7 bullets in the same language as the candidate resume: each must target ONE gap or partial row (implicitly). No generic soft skills unless the JD asks. Reuse JD keywords only when supported by existing resume facts; never invent outcomes.",
    },
    reasoningSummary: {
      type: SchemaType.STRING,
      description:
        "Optional. At most 3 short sentences in the same language as the candidate resume: how you weighed JD vs resume to land on priorities. Plain language only; no numbered steps or chain-of-thought.",
    },
  },
  required: ["jobSummary", "compatibilityExplanation", "jdKeyRequirements", "requirementFit", "missingEmphasis", "revisedBullets"],
};

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function clampInt(n, lo, hi) {
  const x = Math.round(Number(n));
  if (!Number.isFinite(x)) return lo;
  return Math.min(hi, Math.max(lo, x));
}

/** Normalize model fit labels to stable UI buckets (strict: vague positives → partial). */
function normalizeFitLabel(raw) {
  const t = String(raw || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_");
  if (t === "strong" || t === "strong_match") return "strong";
  if (t === "partial" || t === "partial_match" || t === "weak" || t === "low" || t === "match" || t === "full" || t === "high")
    return "partial";
  return "missing";
}

function looksPdfBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 5 && buf.slice(0, 5).toString("ascii").startsWith("%PDF");
}

/** When a model id is retired or overloaded, try the next (404 / 503 from Generative Language API). */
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

/** Sanitize Gemini resume-parse output for the workspace client. */
function normalizeResumeStructureFromGemini(parsed) {
  const c = parsed?.contact || {};
  const contact = {
    firstName: String(c.firstName ?? "").trim(),
    lastName: String(c.lastName ?? "").trim(),
    email: String(c.email ?? "").trim(),
    phone: String(c.phone ?? "").trim(),
  };

  const education = Array.isArray(parsed?.education)
    ? parsed.education
        .slice(0, 15)
        .map((e) => ({
          school: String(e?.school ?? "").trim(),
          degree: String(e?.degree ?? "").trim(),
          dates: String(e?.dates ?? "").trim(),
          notes: String(e?.notes ?? "").trim(),
        }))
        .filter((e) => e.school || e.degree || e.dates || e.notes)
    : [];

  const skills = Array.isArray(parsed?.skills)
    ? parsed.skills
        .map((s) => String(s ?? "").trim())
        .filter(Boolean)
        .filter((s, i, a) => a.indexOf(s) === i)
        .slice(0, 45)
    : [];

  const projects = Array.isArray(parsed?.projects)
    ? parsed.projects
        .slice(0, 15)
        .map((p) => {
          const bullets = Array.isArray(p?.bullets)
            ? p.bullets
                .map((b) => String(b ?? "").trim())
                .filter(Boolean)
                .slice(0, 20)
            : [];
          return {
            name: String(p?.name ?? "").trim(),
            summary: String(p?.summary ?? "").trim(),
            bullets,
          };
        })
        .filter((p) => p.name || p.summary || p.bullets.length)
    : [];

  const experience = Array.isArray(parsed?.experience)
    ? parsed.experience
        .slice(0, 25)
        .map((x) => {
          const bullets = Array.isArray(x?.bullets)
            ? x.bullets
                .map((b) => String(b ?? "").trim())
                .filter(Boolean)
                .slice(0, 25)
            : [];
          return {
            company: String(x?.company ?? "").trim(),
            role: String(x?.role ?? "").trim(),
            dates: String(x?.dates ?? "").trim(),
            bullets: bullets.length ? bullets : [""],
          };
        })
        .filter((x) => x.company || x.role || x.dates || (x.bullets.length && x.bullets.some(Boolean)))
    : [];

  return { contact, education, skills, projects, experience };
}

/**
 * GET /api/resume/draft
 * Returns the authenticated user's saved resume text (for clients that prefer fetch over SSR).
 */
router.get("/draft", async (req, res) => {
  try {
    const user = await User.findById(req.session.user.id).select("savedResumeText updatedAt").lean();
    const text = typeof user?.savedResumeText === "string" ? user.savedResumeText : "";
    return res.json({
      text,
      updatedAt: user?.updatedAt ? new Date(user.updatedAt).toISOString() : null,
    });
  } catch (err) {
    console.error("GET /api/resume/draft:", err);
    return res.status(500).json({ error: "Could not load saved resume." });
  }
});

/**
 * PUT /api/resume/draft
 * Body: { text: string } — replaces saved resume (empty string clears). Max length matches /suggest.
 */
router.put("/draft", async (req, res) => {
  try {
    const { text } = req.body;
    if (text === undefined) {
      return res.status(400).json({
        error: "Invalid request.",
        details: 'Send JSON { "text": "..." }. Use an empty string to clear the saved resume.',
      });
    }
    if (typeof text !== "string") {
      return res.status(400).json({
        error: "Invalid request.",
        details: "text must be a string.",
      });
    }
    if (text.length > MAX_RESUME_CHARS) {
      return res.status(400).json({
        error: "Resume too long.",
        details: `text must be at most ${MAX_RESUME_CHARS} characters.`,
      });
    }

    const trimmed = text.trim();
    const hasResume = trimmed.length > 0;

    const user = await User.findByIdAndUpdate(
      req.session.user.id,
      { $set: { savedResumeText: text, hasResume } },
      { new: true, runValidators: true }
    ).select("savedResumeText hasResume updatedAt");

    if (!user) {
      return res.status(404).json({ error: "User not found." });
    }

    return res.json({
      message: "Resume saved.",
      text: user.savedResumeText || "",
      hasResume: !!user.hasResume,
      updatedAt: user.updatedAt ? new Date(user.updatedAt).toISOString() : null,
    });
  } catch (err) {
    console.error("PUT /api/resume/draft:", err);
    if (err?.name === "ValidationError") {
      return res.status(400).json({ error: "Validation failed.", details: err.message });
    }
    return res.status(500).json({ error: "Could not save resume." });
  }
});

/**
 * GET /api/resume/download
 * Streams a PDF built from the user's saved resume plain text (same source as /draft).
 */
router.get("/download", async (req, res) => {
  try {
    const user = await User.findById(req.session.user.id).select("savedResumeText").lean();
    const text = typeof user?.savedResumeText === "string" ? user.savedResumeText : "";
    pipeResumePdf(res, text);
  } catch (err) {
    console.error("GET /api/resume/download:", err);
    if (!res.headersSent) {
      return res.status(500).json({ error: "Could not generate PDF." });
    }
  }
});

/**
 * POST /api/resume/extract-text
 * multipart field name: file
 * Returns: { text: string }
 */
router.post("/extract-text", (req, res) => {
  uploadResumeFile.single("file")(req, res, async (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({
            error: "File too large.",
            details: `Maximum size is ${Math.round(MAX_FILE_BYTES / (1024 * 1024))} MB.`,
          });
        }
        return res.status(400).json({
          error: "Upload failed.",
          details: err.message || String(err),
        });
      }
      return res.status(400).json({
        error: "Invalid file.",
        details: err.message || "Upload a .txt, .md, .pdf, .doc, or .docx file.",
      });
    }

    if (!req.file || !req.file.buffer) {
      return res.status(400).json({
        error: "No file.",
        details: "Choose a .txt, .md, .pdf, .doc, or .docx file to upload.",
      });
    }

    try {
      const buf = req.file.buffer;
      const mime = String(req.file.mimetype || "").toLowerCase();
      const ext = resumeFileExtLower(req.file.originalname);
      let text = "";

      if (mime === "application/pdf" || ext === "pdf" || looksPdfBuffer(buf)) {
        const parser = new PDFParse({ data: buf });
        try {
          const parsed = await parser.getText();
          text = typeof parsed.text === "string" ? parsed.text : "";
        } finally {
          await parser.destroy();
        }
      } else if (
        ext === "doc" ||
        ext === "docx" ||
        mime === "application/msword" ||
        mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      ) {
        const doc = await wordResumeExtractor.extract(buf);
        text = typeof doc.getBody === "function" ? String(doc.getBody() || "") : "";
      } else {
        text = buf.toString("utf8");
      }

      const trimmed = text.trim();
      if (!trimmed) {
        return res.status(400).json({
          error: "Empty file.",
          details: "No readable text was found. Try a different export or paste the text manually.",
        });
      }

      if (trimmed.length > MAX_RESUME_CHARS) {
        return res.status(400).json({
          error: "Resume too long.",
          details: `Extracted text must be at most ${MAX_RESUME_CHARS} characters.`,
        });
      }

      return res.json({ text: trimmed });
    } catch (e) {
      console.error("POST /api/resume/extract-text:", e);
      const msg = e?.message || String(e);
      return res.status(400).json({
        error: "Could not read file.",
        details: msg.length > 200 ? msg.slice(0, 200) + "…" : msg,
      });
    }
  });
});

/**
 * POST /api/resume/parse-structure
 * Body: { resumeText: string }
 * Returns: { contact, education[], skills[] (strings), projects[], experience[], model }
 */
router.post("/parse-structure", async (req, res) => {
  try {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return res.status(503).json({
        error: "AI is not configured.",
        details: "Set GEMINI_API_KEY in your .env file (see .env.example).",
      });
    }

    const { resumeText } = req.body;
    if (!isNonEmptyString(resumeText)) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "resumeText is required and must be a non-empty string.",
      });
    }

    const trimmed = resumeText.trim();
    if (trimmed.length > MAX_RESUME_CHARS) {
      return res.status(400).json({
        error: "Resume too long.",
        details: `resumeText must be at most ${MAX_RESUME_CHARS} characters.`,
      });
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const generationConfig = {
      responseMimeType: "application/json",
      responseSchema: resumeParseStructureSchema,
      temperature: 0.05,
      maxOutputTokens: 8192,
    };

    const userPrompt = [
      GEMINI_LANGUAGE_MATCH,
      "Keep all extracted wording in the same language as the resume text below.",
      "You are a precise resume parser. The input may be messy (PDF extraction, odd line breaks). Recover structure from headings and indentation, but every fact must still come from the text below.",
      "",
      "Before emitting JSON, privately verify: section boundaries; which lines belong to paid employment vs projects vs education; that each scalar string is grounded in the source; that you are not merging unrelated roles.",
      "",
      "Rules:",
      "- Verbatim priority: copy employer names, school names, job titles, degrees, dates, emails, and phone numbers from the source whenever they appear. Only trim whitespace or obvious OCR noise.",
      "- Never invent employers, titles, dates, degrees, schools, metrics, or tools. If unsure, use empty string or [].",
      "- Map synonyms to the schema: e.g. 'Professional experience', 'Work history', 'Employment' → experience. 'Technical skills', 'Core competencies' → skills.",
      "- experience: one object per job. If a line combines role + company + dates (e.g. 'Senior PM, Acme Inc — 2020–2023' or 'Engineer at Beta (Jan 2021 - Present)'), split into role, company, and dates fields faithfully.",
      "- Do not put internships or volunteer lines into projects unless they are clearly labeled as projects/portfolio.",
      "- experience.bullets: one string per bullet; strip leading '-', '*', '•', or list numbers only; keep the rest of the wording from the resume.",
      "- skills: split comma/pipe-separated lists; dedupe; max 40 short items that actually appear in the text.",
      "- education: one object per school block; [] if there is no education section.",
      "- projects: only clearly labeled projects, portfolios, or capstones; [] if none.",
      "- contact: parse first/last name from the top header line when present; email and phone must match substrings in the text when they exist.",
      "",
      "### Resume text",
      trimmed,
    ].join("\n");

    const systemInstruction = [
      outputDisciplineBlock(),
      resumeParseStructureLanguageRules(),
      "Respond with JSON matching the schema exactly. No markdown, no keys outside the schema, no commentary or hidden notes. Prefer empty values over guessing; never fabricate.",
    ].join("\n\n");

    const modelTryOrder = buildGeminiModelTryOrder();
    let result = null;
    let modelUsed = null;
    let lastModelErr = null;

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
        lastModelErr = e;
        if (isRetryableGeminiModelError(e)) {
          console.warn(
            `POST /api/resume/parse-structure: model ${modelName} unavailable, trying next (${e?.status || e?.message || e})`
          );
          continue;
        }
        throw e;
      }
    }

    if (!result) {
      const msg = lastModelErr?.message || String(lastModelErr);
      return res.status(502).json({
        error: "Could not parse resume.",
        details:
          (msg.length > 220 ? msg.slice(0, 220) + "…" : msg) +
          " Tried: " +
          modelTryOrder.join(", ") +
          ". Set GEMINI_MODEL in .env if needed.",
      });
    }

    let parsed;
    try {
      parsed = parseGeminiJsonText(result.response.text());
    } catch (e) {
      console.error("parse-structure JSON parse error:", e, result.response.text()?.slice(0, 400));
      return res.status(502).json({
        error: "AI returned invalid data.",
        details: "Try again in a moment.",
      });
    }

    const normalized = normalizeResumeStructureFromGemini(parsed);
    return res.json({
      message: "Resume structured.",
      model: modelUsed,
      ...normalized,
    });
  } catch (err) {
    console.error("POST /api/resume/parse-structure:", err);
    const msg = err?.message || String(err);
    return res.status(502).json({
      error: "Could not parse resume.",
      details: msg.length > 200 ? msg.slice(0, 200) + "…" : msg,
    });
  }
});

/**
 * POST /api/resume/ai-rewrite
 * Body: { scope: "resume" | "snippet", text: string, instruction?: string }
 * Returns: { revisedText: string, model: string }
 */
router.post("/ai-rewrite", async (req, res) => {
  try {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return res.status(503).json({
        error: "AI is not configured.",
        details: "Set GEMINI_API_KEY in your .env file (see .env.example).",
      });
    }

    const { scope, text, instruction, mode, jobId, analysisContext } = req.body;
    if (scope !== "resume" && scope !== "snippet") {
      return res.status(400).json({
        error: "Invalid request.",
        details: 'scope must be "resume" or "snippet".',
      });
    }
    if (!isNonEmptyString(text)) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "text is required and must be a non-empty string.",
      });
    }

    const trimmed = text.trim();
    if (trimmed.length > MAX_RESUME_CHARS) {
      return res.status(400).json({
        error: "Text too long.",
        details: `text must be at most ${MAX_RESUME_CHARS} characters.`,
      });
    }

    const rewriteMode = mode === "tailor" ? "tailor" : "clarity";
    const instr =
      typeof instruction === "string" && instruction.trim()
        ? instruction.trim().slice(0, 2000)
        : scope === "resume"
          ? rewriteMode === "tailor"
            ? "Tailor this resume for the selected job while preserving truthful evidence and measurable outcomes."
            : "Improve clarity and strength while preserving facts, ownership, and measurable impact."
          : "Tighten wording; keep facts.";

    let selectedJob = null;
    if (scope === "resume" && isNonEmptyString(jobId) && mongoose.Types.ObjectId.isValid(String(jobId).trim())) {
      selectedJob = await Job.findOne({
        _id: String(jobId).trim(),
        userId: req.session.user.id,
      })
        .select("company role jd")
        .lean();
    }
    if (scope === "resume" && rewriteMode === "tailor" && !selectedJob) {
      return res.status(400).json({
        error: "Select a target job first.",
        details: "Tailor for This Job requires a valid selected job.",
      });
    }

    const safeRequirementFit = Array.isArray(analysisContext?.requirementFit)
      ? analysisContext.requirementFit
          .map((r) => ({
            requirement: typeof r?.requirement === "string" ? r.requirement.trim() : "",
            fit: r?.fit === "strong" || r?.fit === "partial" || r?.fit === "missing" ? r.fit : "partial",
            evidence: typeof r?.evidence === "string" ? r.evidence.trim() : "",
          }))
          .filter((r) => r.requirement)
          .slice(0, 60)
      : [];
    const safeMatchedSkills = Array.isArray(analysisContext?.matchedSkills)
      ? analysisContext.matchedSkills.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 80)
      : [];
    const safeMissingEmphasis =
      typeof analysisContext?.missingEmphasis === "string" ? analysisContext.missingEmphasis.trim().slice(0, 3000) : "";

    const genAI = new GoogleGenerativeAI(apiKey);
    const generationConfig = {
      responseMimeType: "application/json",
      responseSchema: aiRewriteResponseSchema,
      temperature: scope === "resume" ? 0.38 : 0.35,
      maxOutputTokens: 8192,
    };

    const userPrompt =
      scope === "resume"
        ? [
            GEMINI_LANGUAGE_MATCH,
            "Write revisedText and editorNote in the same language as the resume plain text below (not necessarily the instruction).",
            "You are an expert resume editor.",
            "Revise the resume according to the instruction and selected mode.",
            "",
            "Hard constraints (must follow):",
            "- Preserve all quantified evidence and metrics (numbers, %, $, x, +, dates where tied to outcomes).",
            "- Do not reduce ownership, impact, or specificity.",
            "- Do not invent employers, titles, dates, tools, certifications, projects, responsibilities, or outcomes.",
            "- Preserve section structure and ordering unless a very small move improves clarity without losing facts.",
            "- If a rewrite would weaken strength or alignment, keep wording close to original instead of over-editing.",
            "",
            rewriteMode === "tailor"
              ? "Mode: Tailor for This Job. Keep role-relevant JD language where truthful and supported by resume evidence."
              : "Mode: Improve Clarity. Prioritize readability and stronger phrasing while preserving evidence.",
            "",
            selectedJob
              ? [
                  "### Selected job context",
                  `Company: ${selectedJob.company || ""}`,
                  `Role: ${selectedJob.role || ""}`,
                  "JD:",
                  selectedJob.jd || "",
                ].join("\n")
              : "### Selected job context\n(no selected job provided)",
            "",
            safeMatchedSkills.length
              ? ["### Existing matched skills (retain signal)", safeMatchedSkills.join(", ")].join("\n")
              : "### Existing matched skills (retain signal)\n(none provided)",
            "",
            safeMissingEmphasis
              ? ["### Missing emphasis to address when possible", safeMissingEmphasis].join("\n")
              : "### Missing emphasis to address when possible\n(none provided)",
            "",
            safeRequirementFit.length
              ? [
                  "### Requirement-fit rows from latest analysis (reference only; do not fabricate evidence)",
                  JSON.stringify(safeRequirementFit.slice(0, 18)),
                ].join("\n")
              : "### Requirement-fit rows from latest analysis\n(none provided)",
            "",
            "### Instruction",
            instr,
            "",
            "### Resume text",
            trimmed,
          ].join("\n")
        : [
            GEMINI_LANGUAGE_MATCH,
            "Write revisedText and editorNote in the same language as the snippet below (### Text).",
            "Improve the resume snippet below according to the instruction.",
            "Internally compare each line to the instruction; keep facts intact; prefer minimal edits unless the user asks for a larger rewrite.",
            "If the input has multiple non-empty lines, keep one output line per idea (bullet) unless the user explicitly asks to merge lines.",
            "Do not prefix lines with '-', '•', '*', or numbers.",
            "",
            "### Instruction",
            instr,
            "",
            "### Text",
            trimmed,
          ].join("\n");

    const systemInstruction = [
      outputDisciplineBlock(),
      resumeAiRewriteLanguageRules(),
      'Return JSON only with keys revisedText (required full result; newlines allowed inside the string) and editorNote (optional, per schema). No other keys. No prose outside JSON.',
    ].join("\n\n");

    const modelTryOrder = buildGeminiModelTryOrder();
    let result = null;
    let modelUsed = null;
    let lastModelErr = null;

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
        lastModelErr = e;
        if (isRetryableGeminiModelError(e)) {
          console.warn(
            `POST /api/resume/ai-rewrite: model ${modelName} unavailable, trying next (${e?.status || e?.message || e})`
          );
          continue;
        }
        throw e;
      }
    }

    if (!result) {
      const msg = lastModelErr?.message || String(lastModelErr);
      return res.status(502).json({
        error: "Could not run AI rewrite.",
        details:
          (msg.length > 220 ? msg.slice(0, 220) + "…" : msg) +
          " Tried: " +
          modelTryOrder.join(", ") +
          ". Set GEMINI_MODEL in .env if needed.",
      });
    }

    let parsed;
    try {
      parsed = parseGeminiJsonText(result.response.text());
    } catch (e) {
      console.error("ai-rewrite JSON parse error:", e, result.response.text()?.slice(0, 400));
      return res.status(502).json({
        error: "AI returned invalid data.",
        details: "Try again in a moment.",
      });
    }

    const revised = String(parsed?.revisedText ?? "").trim();
    if (!revised) {
      return res.status(502).json({
        error: "Empty AI response.",
        details: "Try a different instruction or shorter text.",
      });
    }
    if (revised.length > MAX_RESUME_CHARS) {
      return res.status(400).json({
        error: "AI output too long.",
        details: `Revised text must be at most ${MAX_RESUME_CHARS} characters.`,
      });
    }

    const editorNote = typeof parsed?.editorNote === "string" ? parsed.editorNote.trim().slice(0, 500) : "";

    let accepted = true;
    let validation = null;
    let validationMessage = "";

    if (scope === "resume") {
      const beforeText = trimmed;
      const afterText = revised;
      const jdForVal = selectedJob?.jd || "";
      const beforeMetrics = extractQuantifiedTokens(beforeText);
      const afterMetrics = extractQuantifiedTokens(afterText);
      const missingMetrics = beforeMetrics.filter((m) => !afterMetrics.includes(m));

      const beforeKeyword = jdForVal ? scoreKeywordMatch(jdForVal, beforeText) : null;
      const afterKeyword = jdForVal ? scoreKeywordMatch(jdForVal, afterText) : null;
      const beforeImpact = scoreImpactEvidence(beforeText);
      const afterImpact = scoreImpactEvidence(afterText);
      const beforeClarity = scoreClarityStructure(beforeText);
      const afterClarity = scoreClarityStructure(afterText);
      const beforeRole = scoreRewriteRoleAlignmentProxy({
        jobRole: selectedJob?.role || "",
        jobCompany: selectedJob?.company || "",
        jd: jdForVal,
        matchedSkills: safeMatchedSkills,
        missingEmphasis: safeMissingEmphasis,
        text: beforeText,
      });
      const afterRole = scoreRewriteRoleAlignmentProxy({
        jobRole: selectedJob?.role || "",
        jobCompany: selectedJob?.company || "",
        jd: jdForVal,
        matchedSkills: safeMatchedSkills,
        missingEmphasis: safeMissingEmphasis,
        text: afterText,
      });

      const delta = {
        keywordMatch: beforeKeyword == null || afterKeyword == null ? null : afterKeyword - beforeKeyword,
        roleAlignment: afterRole - beforeRole,
        impactEvidence: afterImpact - beforeImpact,
        clarity: afterClarity - beforeClarity,
      };
      const regressed = [];
      if (delta.keywordMatch != null && delta.keywordMatch < -4) regressed.push("keywordMatch");
      if (delta.roleAlignment < -6) regressed.push("roleAlignment");
      if (delta.impactEvidence < -4) regressed.push("impactEvidence");
      if (delta.clarity < -8) regressed.push("clarity");
      if (beforeMetrics.length > 0 && missingMetrics.length > 0) regressed.push("metricsPreservation");

      accepted = regressed.length === 0;
      validationMessage = accepted
        ? "Rewrite passed guardrails."
        : "Rewrite withheld because it weakened one or more validation dimensions.";
      validation = {
        mode: rewriteMode,
        before: {
          keywordMatch: beforeKeyword,
          roleAlignment: beforeRole,
          impactEvidence: beforeImpact,
          clarity: beforeClarity,
        },
        after: {
          keywordMatch: afterKeyword,
          roleAlignment: afterRole,
          impactEvidence: afterImpact,
          clarity: afterClarity,
        },
        delta,
        metrics: {
          totalBefore: beforeMetrics.length,
          kept: beforeMetrics.length - missingMetrics.length,
          missing: missingMetrics,
        },
        regressed,
      };
    }

    return res.json({
      message: accepted ? "Rewrite complete." : validationMessage,
      model: modelUsed,
      accepted,
      revisedText: accepted ? revised : trimmed,
      candidateText: accepted ? null : revised,
      editorNote,
      validation,
    });
  } catch (err) {
    console.error("POST /api/resume/ai-rewrite:", err);
    const msg = err?.message || String(err);
    return res.status(502).json({
      error: "Could not run AI rewrite.",
      details: msg.length > 200 ? msg.slice(0, 200) + "…" : msg,
    });
  }
});

/**
 * POST /api/resume/suggest
 * Body: { resumeText: string, jobId: string }
 * Returns: jobSummary, compatibilityScore (derived), scoreBreakdown, compatibilityExplanation,
 * jdKeyRequirements, requirementFit[], missingEmphasis, revisedBullets[], reasoningSummary, meta.
 */
router.post("/suggest", async (req, res) => {
  try {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return res.status(503).json({
        error: "AI is not configured.",
        details: "Set GEMINI_API_KEY in your .env file (see .env.example).",
      });
    }

    const { resumeText, jobId } = req.body;

    if (!isNonEmptyString(jobId) || !mongoose.Types.ObjectId.isValid(jobId.trim())) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "jobId must be a valid job id.",
      });
    }

    if (!isNonEmptyString(resumeText)) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "resumeText is required and must be a non-empty string.",
      });
    }

    const trimmedResume = resumeText.trim();
    if (trimmedResume.length > MAX_RESUME_CHARS) {
      return res.status(400).json({
        error: "Resume too long.",
        details: `resumeText must be at most ${MAX_RESUME_CHARS} characters.`,
      });
    }

    const job = await Job.findOne({
      _id: jobId.trim(),
      userId: req.session.user.id,
    })
      .select("company role jd")
      .lean();

    if (!job) {
      return res.status(404).json({
        error: "Job not found.",
        details: "No job with this id exists for your account.",
      });
    }

    const jd = (job.jd || "").trim();
    if (!jd) {
      return res.status(400).json({
        error: "Job has no description.",
        details: "Add a JD to this job on the Jobs page before requesting suggestions.",
      });
    }

    const genAI = new GoogleGenerativeAI(apiKey);
    const generationConfig = {
      responseMimeType: "application/json",
      responseSchema: suggestionResponseSchema,
      temperature: 0.18,
      maxOutputTokens: 6144,
    };

    const userPrompt = [
      GEMINI_LANGUAGE_MATCH,
      "Write all narrative fields in the same language as the candidate resume (### Candidate resume); if the JD differs, paraphrase into the resume language.",
      "You compare ONE candidate resume to ONE job description (JD) for ONE target role. Be STRICT: skeptical defaults, evidence-first, no cheerleading.",
      "Everything you output must be traceable to that JD and that resume text.",
      "",
      "Work through the comparison internally in this order (do not narrate these phases in the JSON): distill concrete JD requirements; map each to explicit resume evidence; assign fit labels with a harsh bar; then write jdKeyRequirements, requirementFit rows, narratives, and gap-targeted revisedBullets.",
      "The server will compute numeric scores from your requirementFit rows plus deterministic text checks—your job is accurate rows and helpful prose, not inventing a headline score.",
      "",
      "Fit bar: strong means explicit resume proof that clearly satisfies the requirement; partial means related but vague, implied, or a lone keyword without context; missing means not evidenced. If unsure between strong and partial, choose partial.",
      "requirementFit quality matters: each row should reference a concrete JD ask; partial/missing rows should reflect real gaps so downstream scoring stays honest.",
      "jdKeyRequirements must be hard-edged bullets taken from THIS JD only—no generic recruiting clichés.",
      "revisedBullets: each bullet should close a specific gap or strengthen a partial row; tie to JD nouns where honest. Never invent employers, titles, dates, degrees, promotions, or metrics.",
      "",
      "### Target role",
      `Company: ${job.company}`,
      `Title: ${job.role}`,
      "",
      "### Job description (JD)",
      jd,
      "",
      "### Candidate resume",
      trimmedResume,
    ].join("\n");

    const systemInstruction = [
      outputDisciplineBlock(),
      resumeSuggestLanguageRules(),
      "Return JSON that matches the response schema exactly. No markdown, no prose outside JSON.",
      "requirementFit.fit must be only: strong | partial | missing (lowercase). Default bias: partial over strong when evidence is thin.",
      "Never label strong unless evidence quotes or tightly paraphrases specific resume content for that requirement.",
      "If the JD is vague, output fewer jdKeyRequirements—do not invent strict demands.",
      "Keep strings concise; revisedBullets: one sentence each unless a second clause adds JD-specific detail.",
      "If you populate reasoningSummary, 2–3 short sentences: what most helps or hurts this candidate for THIS role (no numbers). Avoid process narration.",
    ].join("\n\n");

    const modelTryOrder = buildGeminiModelTryOrder();
    let result = null;
    let modelUsed = null;
    let lastModelErr = null;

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
        lastModelErr = e;
        if (isRetryableGeminiModelError(e)) {
          console.warn(`POST /api/resume/suggest: model ${modelName} unavailable, trying next (${e?.status || e?.message || e})`);
          continue;
        }
        throw e;
      }
    }

    if (!result) {
      const msg = lastModelErr?.message || String(lastModelErr);
      return res.status(502).json({
        error: "Could not generate suggestions.",
        details:
          (msg.length > 220 ? msg.slice(0, 220) + "…" : msg) +
          " Tried: " +
          modelTryOrder.join(", ") +
          ". Set GEMINI_MODEL in .env to a model that works in Google AI Studio for your key.",
      });
    }

    const rawText = result.response.text();
    let parsed;
    try {
      parsed = parseGeminiJsonText(rawText);
    } catch (e) {
      console.error("Gemini JSON parse error:", e, rawText?.slice(0, 500));
      return res.status(502).json({
        error: "AI returned invalid data.",
        details: "Try again in a moment.",
      });
    }

    const jobSummary = typeof parsed.jobSummary === "string" ? parsed.jobSummary.trim() : "";
    const compatibilityExplanation =
      typeof parsed.compatibilityExplanation === "string" ? parsed.compatibilityExplanation.trim() : "";
    const jdKeyRequirements = Array.isArray(parsed.jdKeyRequirements)
      ? parsed.jdKeyRequirements.map(String).map((s) => s.trim()).filter(Boolean)
      : [];
    const requirementFitRaw = Array.isArray(parsed.requirementFit) ? parsed.requirementFit : [];
    const requirementFit = requirementFitRaw
      .map((row) => ({
        requirement: typeof row?.requirement === "string" ? row.requirement.trim() : "",
        fit: normalizeFitLabel(row?.fit),
        evidence: typeof row?.evidence === "string" ? row.evidence.trim() : "",
      }))
      .filter((row) => row.requirement);
    const missingEmphasis = typeof parsed.missingEmphasis === "string" ? parsed.missingEmphasis.trim() : "";
    const revisedBullets = Array.isArray(parsed.revisedBullets)
      ? parsed.revisedBullets.map(String).map((s) => s.trim()).filter(Boolean)
      : [];
    let reasoningSummary =
      typeof parsed.reasoningSummary === "string" ? parsed.reasoningSummary.trim().slice(0, 800) : "";

    const scoreBreakdown = computeTailorScores({
      jd,
      resumeText: trimmedResume,
      requirementFit,
      jobRole: job.role,
      jobCompany: job.company,
    });
    const compatibilityScore = clampInt(scoreBreakdown.overall, 0, 100);

    const scoreAppend = scoreBreakdown.summaryLine;
    reasoningSummary = [reasoningSummary, scoreAppend].filter(Boolean).join("\n\n").slice(0, 2200);

    return res.json({
      message: "Suggestions generated.",
      jobSummary,
      compatibilityScore,
      scoreBreakdown: {
        keywordMatch: scoreBreakdown.keywordMatch,
        roleAlignment: scoreBreakdown.roleAlignment,
        impactEvidence: scoreBreakdown.impactEvidence,
        clarityStructure: scoreBreakdown.clarityStructure,
        overall: compatibilityScore,
        weights: scoreBreakdown.weights,
        methodology: scoreBreakdown.methodology,
      },
      compatibilityExplanation,
      jdKeyRequirements,
      requirementFit,
      missingEmphasis,
      revisedBullets,
      reasoningSummary,
      meta: {
        jobId: job._id.toString(),
        company: job.company,
        role: job.role,
        model: modelUsed,
      },
    });
  } catch (err) {
    console.error("POST /api/resume/suggest:", err);
    const msg = err?.message || String(err);
    return res.status(502).json({
      error: "Could not generate suggestions.",
      details: msg.length > 200 ? msg.slice(0, 200) + "…" : msg,
    });
  }
});

module.exports = router;
