/**
 * Interview practice API (Gemini):
 * POST /api/interview/question — generate + save question (behavioral|technical).
 * GET  /api/interview/question/latest?jobId=
 * POST /api/interview/evaluate — score answer + feedback + refinedAnswer (1–7 rubric); persists InterviewHistory.
 * GET  /api/interview/history — list past sessions (optional ?jobId=).
 * GET  /api/interview/summary — user-level averages + weakest dimension from history.
 * GET  /api/interview/history/:id — one session (full feedback + refined answer).
 * DELETE /api/interview/history/:id — remove session for current user.
 */
const crypto = require("crypto");
const express = require("express");
const mongoose = require("mongoose");
const { GoogleGenerativeAI, SchemaType } = require("@google/generative-ai");
const Job = require("../models/Job");
const InterviewHistory = require("../models/InterviewHistory");
const { outputDisciplineBlock } = require("../lib/geminiOutputDiscipline");
const {
  GEMINI_LANGUAGE_MATCH,
  interviewQuestionLanguageRules,
  interviewEvaluateLanguageRules,
} = require("../lib/geminiLanguage");
const { parseGeminiJsonText } = require("../lib/parseGeminiJson");

const router = express.Router();

const MAX_JD_CHARS = 14000;
const MAX_SAVED_QUESTIONS_PER_JOB = 80;
/** Max prior questions to pass into the model (anti-repeat). */
const PRIOR_QUESTIONS_FOR_PROMPT = 16;
/** Interview history rows to scan for duplicate question text. */
const QUESTION_HISTORY_LOOKBACK = 28;
/** Gemini retries when output is too similar to a prior question. */
const QUESTION_DEDUPE_ATTEMPTS = 3;

/**
 * Rotating angles so each generation is not the same "tell me about a time" trope.
 * category is enforced in system instructions for variety between behavioral and technical.
 */
const INTERVIEW_QUESTION_PRESETS = [
  {
    category: "behavioral",
    focus:
      "Conflict or disagreement with a teammate or manager: how they moved toward a decision and what they learned.",
  },
  {
    category: "behavioral",
    focus:
      "Deadline slip, reprioritization, or scope change mid-project—how they communicated and re-planned.",
  },
  {
    category: "behavioral",
    focus: "Difficult feedback (given or received): how they responded and what they changed afterward.",
  },
  {
    category: "behavioral",
    focus: "Mentoring, onboarding, or raising quality for a less experienced teammate.",
  },
  {
    category: "behavioral",
    focus: "Vague or shifting requirements: how they drove clarity before committing to a solution.",
  },
  {
    category: "behavioral",
    focus: "A mistake, outage, or failed bet they owned: what happened next and what they improved.",
  },
  {
    category: "behavioral",
    focus: "Cross-functional tension or a hard stakeholder: influence, tradeoffs, and outcome.",
  },
  {
    category: "behavioral",
    focus: "A measurable improvement to a process, metric, or quality bar (before vs after).",
  },
  {
    category: "behavioral",
    focus: "Influencing without authority: aligning teams or leadership on a contentious plan.",
  },
  {
    category: "technical",
    focus:
      "Design or critique a system relevant to the JD: components, interfaces, tradeoffs, and failure modes (no hand-wavy buzzwords).",
  },
  {
    category: "technical",
    focus: "Debugging a serious production or customer-facing issue: isolation, tools, and how they prevented recurrence.",
  },
  {
    category: "technical",
    focus: "Latency, cost, or reliability tradeoff for a feature or stack choice tied to this role.",
  },
  {
    category: "technical",
    focus: "How they validate correctness or quality—tests, review, data checks, monitoring—for work like this role.",
  },
  {
    category: "technical",
    focus: "Deep domain question drawn from nouns in the JD (data model, API, pipeline, security model, etc.).",
  },
  {
    category: "technical",
    focus: "Scaling or performance: finding a bottleneck and what they changed (measurement + fix).",
  },
  {
    category: "technical",
    focus: "Security, privacy, or compliance tension relevant to the JD—balancing risk and shipping.",
  },
];

function normalizeQuestionFingerprint(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function isNearDuplicateQuestion(newText, priorFingerprints) {
  const n = normalizeQuestionFingerprint(newText);
  if (n.length < 28) return false;
  for (const f of priorFingerprints) {
    if (!f || f.length < 28) continue;
    if (n === f) return true;
    let i = 0;
    const m = Math.min(n.length, f.length);
    while (i < m && n[i] === f[i]) i += 1;
    if (i >= 52) return true;
    const take = Math.min(56, f.length, n.length);
    if (take >= 40 && (n.includes(f.slice(0, take)) || f.includes(n.slice(0, take)))) return true;
  }
  return false;
}

/**
 * Prior questions for anti-repeat: recent interview sessions first, then recent generated-only prompts.
 * Deduped by normalized text.
 */
function collectPriorQuestionTexts(savedInterviewQuestions, historyQuestionsNewestFirst) {
  const out = [];
  const seen = new Set();
  const pushUnique = (t) => {
    const x = String(t || "").trim();
    if (!x) return;
    const fp = normalizeQuestionFingerprint(x);
    if (!fp || seen.has(fp)) return;
    seen.add(fp);
    out.push(x);
  };

  if (Array.isArray(historyQuestionsNewestFirst)) {
    for (const t of historyQuestionsNewestFirst) {
      pushUnique(t);
      if (out.length >= PRIOR_QUESTIONS_FOR_PROMPT) return out;
    }
  }
  if (Array.isArray(savedInterviewQuestions)) {
    for (let i = savedInterviewQuestions.length - 1; i >= 0; i -= 1) {
      pushUnique(savedInterviewQuestions[i] && savedInterviewQuestions[i].text);
      if (out.length >= PRIOR_QUESTIONS_FOR_PROMPT) break;
    }
  }
  return out;
}
const MAX_QUESTION_CHARS = 4000;
const MAX_ANSWER_CHARS = 24000;
/** Keep AI feedback and refined answer concise for the interview UI. */
const MAX_EVAL_FEEDBACK_CHARS = 1800;
const MAX_EVAL_REFINED_CHARS = 2400;
const ANSWER_PREVIEW_CHARS = 220;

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
  const t = String(raw || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_");
  if (t === "technical" || t === "tech" || t === "hard_skill" || t === "domain") return "technical";
  return "behavioral";
}

/** Presets for POST /question when client requests behavioral | technical only. */
function getPresetsForCategory(category) {
  const c = category === "technical" ? "technical" : "behavioral";
  const pool = INTERVIEW_QUESTION_PRESETS.filter((p) => p.category === c);
  return pool.length ? pool : INTERVIEW_QUESTION_PRESETS;
}

const interviewQuestionSchema = {
  type: SchemaType.OBJECT,
  properties: {
    question: {
      type: SchemaType.STRING,
      description:
        "Exactly one interview question, phrased as the interviewer would say it aloud, in the same language as the job description. No numbering, no preamble, no meta-commentary.",
    },
    category: {
      type: SchemaType.STRING,
      description:
        "Exactly one of: behavioral | technical (lowercase). behavioral = past behavior, STAR scenarios, collaboration, conflict, ambiguity, leadership. technical = tools, systems, architecture, implementation, domain depth tied to the JD.",
    },
  },
  required: ["question", "category"],
};

const interviewEvaluateSchema = {
  type: SchemaType.OBJECT,
  properties: {
    clarity: {
      type: SchemaType.INTEGER,
      description: "1–7 integer: how clear and easy to follow the spoken-style answer is.",
    },
    structure: {
      type: SchemaType.INTEGER,
      description: "1–7 integer: organization (e.g. STAR for behavioral), logical flow.",
    },
    impact: {
      type: SchemaType.INTEGER,
      description: "1–7 integer: concrete outcomes, specificity, credibility without invented facts.",
    },
    roleAlignment: {
      type: SchemaType.INTEGER,
      description: "1–7 integer: fit to THIS role/JD themes when context is provided.",
    },
    feedback: {
      type: SchemaType.STRING,
      description:
        "At most 2 short paragraphs of plain text, compact. Same language as the question-and-answer. Always give actionable coaching. If the candidate gave almost nothing (e.g. 'I don't know'), explain how to recover in an interview and what a strong direction looks like for this JD—never refuse to help. No chain-of-thought.",
    },
    refinedAnswer: {
      type: SchemaType.STRING,
      description:
        "Concise spoken-style reply (~90 sec max), same language as the exchange. If the candidate gave substantive detail: tighten STAR/structure using ONLY their facts—do not invent events or metrics. If they gave almost no substance: provide a JD-grounded ILLUSTRATIVE example or talk-track (hypothetical/sample wording) they could adapt—not refusal text and not framed as their real history unless they gave those facts. NEVER apologize or say you cannot provide an answer.",
    },
  },
  required: ["clarity", "structure", "impact", "roleAlignment", "feedback", "refinedAnswer"],
};

function clampScore1to7(n) {
  const x = Math.round(Number(n));
  if (!Number.isFinite(x)) return 4;
  return Math.min(7, Math.max(1, x));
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

/**
 * GET /api/interview/question/latest?jobId=
 * Most recently saved question for this job (same user), or saved: null.
 */
router.get("/question/latest", async (req, res) => {
  try {
    const jobId = req.query.jobId;
    if (!isNonEmptyString(jobId) || !mongoose.Types.ObjectId.isValid(String(jobId).trim())) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "jobId query parameter must be a valid job id.",
      });
    }

    const job = await Job.findOne({
      _id: jobId.trim(),
      userId: req.session.user.id,
    })
      .select("savedInterviewQuestions")
      .lean();

    if (!job) {
      return res.status(404).json({
        error: "Job not found.",
        details: "No job with this id exists for your account.",
      });
    }

    const arr = Array.isArray(job.savedInterviewQuestions) ? job.savedInterviewQuestions : [];
    if (!arr.length) {
      return res.json({ saved: null });
    }

    const last = arr[arr.length - 1];
    return res.json({
      saved: {
        id: last._id ? String(last._id) : undefined,
        question: String(last.text || "").trim(),
        category: normalizeCategory(last.category),
        savedAt: last.createdAt || null,
      },
    });
  } catch (err) {
    console.error("GET /api/interview/question/latest:", err);
    return res.status(502).json({
      error: "Could not load saved question.",
      details: String(err?.message || err).slice(0, 200),
    });
  }
});

/**
 * POST /api/interview/question
 * Body: { jobId: string, category?: "behavioral" | "technical" }
 * Response: { question, category, savedId?, model? }
 */
router.post("/question", async (req, res) => {
  try {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return res.status(503).json({
        error: "AI is not configured.",
        details: "Set GEMINI_API_KEY in your .env file (see .env.example).",
      });
    }

    const { jobId, category: categoryRaw } = req.body;
    if (!isNonEmptyString(jobId) || !mongoose.Types.ObjectId.isValid(String(jobId).trim())) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "jobId must be a valid job id.",
      });
    }

    const requestedCategory = normalizeCategory(categoryRaw);
    const presetPool = getPresetsForCategory(requestedCategory);

    const job = await Job.findOne({
      _id: jobId.trim(),
      userId: req.session.user.id,
    })
      .select("company role jd savedInterviewQuestions")
      .lean();

    if (!job) {
      return res.status(404).json({
        error: "Job not found.",
        details: "No job with this id exists for your account.",
      });
    }

    const jd = String(job.jd || "").trim();
    if (!jd) {
      return res.status(400).json({
        error: "Job has no description.",
        details: "Add a JD to this job on the Jobs page before generating a question.",
      });
    }

    const jdExcerpt = jd.length > MAX_JD_CHARS ? jd.slice(0, MAX_JD_CHARS) + "…" : jd;

    const historyRows = await InterviewHistory.find({
      userId: req.session.user.id,
      jobId: jobId.trim(),
    })
      .sort({ createdAt: -1 })
      .limit(QUESTION_HISTORY_LOOKBACK)
      .select("question")
      .lean();

    const priorTexts = collectPriorQuestionTexts(
      job.savedInterviewQuestions,
      historyRows.map((h) => h.question)
    );
    const priorFingerprints = priorTexts.map(normalizeQuestionFingerprint).filter(Boolean);

    const genAI = new GoogleGenerativeAI(apiKey);
    const generationConfig = {
      responseMimeType: "application/json",
      responseSchema: interviewQuestionSchema,
      temperature: 0.82,
      topP: 0.92,
      maxOutputTokens: 640,
    };

    const modelTryOrder = buildGeminiModelTryOrder();

    let textToSave = "";
    let category = requestedCategory;
    let modelUsed = null;
    let lastNetworkErr = null;
    let lastParseErr = null;

    for (let attempt = 0; attempt < QUESTION_DEDUPE_ATTEMPTS; attempt++) {
      const preset = presetPool[crypto.randomInt(0, presetPool.length)];

      const retryBlock =
        attempt > 0
          ? [
              "",
              "### Retry",
              "The previous candidate was too similar to an earlier question for this role. Produce a clearly different scenario, stakeholder, and opening line. Keep the same Focus type and JD anchoring.",
            ]
          : [];

      const antiRepeatBlock =
        priorTexts.length > 0
          ? [
              "",
              "### Questions already used for this role (do not repeat or closely paraphrase)",
              "Treat each as off-limits. Pick a different situation, conflict, metric, and opening than any line below:",
              ...priorTexts.map((t, idx) => {
                const line = t.length > 400 ? t.slice(0, 400) + "…" : t;
                return `${idx + 1}. ${line}`;
              }),
            ]
          : [];

      const userPrompt = [
        GEMINI_LANGUAGE_MATCH,
        "Write the interview question in the same language as the job description text below (that text is the language reference).",
        "Generate ONE realistic interview question for a candidate interviewing for the role below.",
        "The question must be tightly tailored: if you could reuse the same question for a different company with only the employer name swapped, it is too generic—start over mentally.",
        "Do not ask multiple questions in one string.",
        "",
        "### Focus for this question (mandatory angle)",
        preset.focus,
        `Set the JSON category field to exactly: ${preset.category} (behavioral = past behavior / STAR; technical = tools, systems, design, or domain depth from the JD).`,
        "Anchor the question using at least two concrete details implied by the JD (e.g. product type, customer, stack, metric, regulation, scale)—not vague soft skills alone.",
        "Vary structure and opening; do not default to the same phrasing you used for similar past prompts.",
        "",
        "### Company",
        job.company || "—",
        "",
        "### Role title",
        job.role || "—",
        "",
        "### Job description",
        jdExcerpt,
        ...retryBlock,
        ...antiRepeatBlock,
      ].join("\n");

      const systemInstruction = [
        outputDisciplineBlock(),
        interviewQuestionLanguageRules(),
        "Return JSON matching the schema exactly.",
        `For this request, category must be exactly the lowercase string ${preset.category}.`,
        "No markdown, no bullet list of questions, no 'Here is your question:' prefix.",
      ].join("\n\n");

      let result = null;
      modelUsed = null;
      lastNetworkErr = null;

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
          lastNetworkErr = e;
          if (isRetryableGeminiModelError(e)) {
            console.warn(`POST /api/interview/question: model ${modelName} retry (${e?.status || e?.message || e})`);
            continue;
          }
          throw e;
        }
      }

      if (!result) {
        return res.status(502).json({
          error: "Could not generate question.",
          details: String(lastNetworkErr?.message || lastNetworkErr || "Model unavailable"),
        });
      }

      let parsed;
      try {
        parsed = parseGeminiJsonText(result.response.text());
      } catch (e) {
        lastParseErr = e;
        console.error("interview question JSON parse error:", e);
        continue;
      }

      const question = typeof parsed?.question === "string" ? parsed.question.trim() : "";
      if (!question || question.length < 12) {
        continue;
      }

      category = requestedCategory;
      const candidate = question.slice(0, 2000);
      textToSave = candidate;

      if (!isNearDuplicateQuestion(candidate, priorFingerprints)) {
        break;
      }
      if (attempt === QUESTION_DEDUPE_ATTEMPTS - 1) {
        console.warn("POST /api/interview/question: accepting last candidate after duplicate retries");
      }
    }

    if (!textToSave || textToSave.length < 12) {
      return res.status(502).json({
        error: lastParseErr ? "AI returned invalid data." : "Empty question from AI.",
        details: lastParseErr ? "Try again in a moment." : "Try again.",
      });
    }

    const updated = await Job.findOneAndUpdate(
      { _id: jobId.trim(), userId: req.session.user.id },
      {
        $push: {
          savedInterviewQuestions: {
            $each: [{ text: textToSave, category }],
            $slice: -MAX_SAVED_QUESTIONS_PER_JOB,
          },
        },
      },
      { new: true, select: "savedInterviewQuestions", runValidators: true }
    );

    let savedId = null;
    if (updated && Array.isArray(updated.savedInterviewQuestions) && updated.savedInterviewQuestions.length) {
      const last = updated.savedInterviewQuestions[updated.savedInterviewQuestions.length - 1];
      savedId = last._id ? last._id.toString() : null;
    }

    return res.json({
      question: textToSave,
      category,
      savedId,
      model: modelUsed,
    });
  } catch (err) {
    console.error("POST /api/interview/question:", err);
    const msg = err?.message || String(err);
    return res.status(502).json({
      error: "Could not generate question.",
      details: msg.length > 200 ? msg.slice(0, 200) + "…" : msg,
    });
  }
});

/**
 * POST /api/interview/evaluate
 * Body: { jobId, question, answer, questionCategory?: "behavioral" | "technical" }
 * Response: { clarity, structure, impact, roleAlignment, feedback, refinedAnswer, model? }
 */
router.post("/evaluate", async (req, res) => {
  try {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return res.status(503).json({
        error: "AI is not configured.",
        details: "Set GEMINI_API_KEY in your .env file (see .env.example).",
      });
    }

    const { jobId, question, answer, questionCategory: qCatRaw } = req.body;
    const questionCategory = normalizeCategory(qCatRaw);
    if (!isNonEmptyString(jobId) || !mongoose.Types.ObjectId.isValid(String(jobId).trim())) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "jobId must be a valid job id.",
      });
    }
    if (!isNonEmptyString(question) || !isNonEmptyString(answer)) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "question and answer are required non-empty strings.",
      });
    }

    const q = question.trim().slice(0, MAX_QUESTION_CHARS);
    const a = answer.trim().slice(0, MAX_ANSWER_CHARS);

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

    const jd = String(job.jd || "").trim();
    const jdExcerpt = jd.length > MAX_JD_CHARS ? jd.slice(0, MAX_JD_CHARS) + "…" : jd;

    const genAI = new GoogleGenerativeAI(apiKey);
    const generationConfig = {
      responseMimeType: "application/json",
      responseSchema: interviewEvaluateSchema,
      temperature: 0.28,
      maxOutputTokens: 1536,
    };

    const userPrompt = [
      GEMINI_LANGUAGE_MATCH,
      "Brevity: feedback = at most 2 short paragraphs, no preamble or recap of the question. refinedAnswer = one tight spoken reply (~90 seconds aloud), not an essay.",
      "Language: match ### Interview question and ### Candidate answer—English with English, Chinese with Chinese; if they differ, use the candidate answer language for feedback and refinedAnswer.",
      "You evaluate a candidate's spoken-style answer to ONE interview question, for practice.",
      "Use the job context to make roleAlignment and feedback concrete (tools, scope, responsibilities mentioned in the JD)—not generic career advice.",
      "Scores 1–7 must reflect evidence in the answer; use low scores (1–3) when they gave almost nothing (e.g. only 'I don't know'); do not inflate.",
      "IMPORTANT — thin or empty answers: If the candidate answer lacks real examples (e.g. 'I don't know', 'not sure', or a few words only), you MUST still produce helpful feedback and refinedAnswer. Do NOT refuse, apologize for being unable to help, or say you have no prepared answer. In refinedAnswer, give an illustrative sample response or talk-track tied to this question and JD—clearly hypothetical or 'you might say something like…'—so they can practice. Never present invented events as the candidate's actual experience.",
      "Substantive answers: In refinedAnswer, tighten their wording and structure using their stated facts only; do not add employers, metrics, or outcomes they did not imply.",
      "Forbidden in feedback or refinedAnswer: phrases like 'I'm sorry', 'I cannot provide', 'I don't have an answer', or any refusal to coach.",
      "",
      "### Company",
      job.company || "—",
      "",
      "### Role title",
      job.role || "—",
      "",
      "### Job description",
      jdExcerpt || "(none)",
      "",
      "### Interview question",
      q,
      "",
      "### Candidate answer",
      a,
    ].join("\n");

    const systemInstruction = [
      outputDisciplineBlock(),
      interviewEvaluateLanguageRules(),
      "Return JSON matching the schema exactly. No markdown outside JSON field values.",
      "feedback: max 2 short paragraphs; dense and specific to this JD; no filler. Always coach—never decline the task.",
      "refinedAnswer: always provide a useful spoken-style reply. For vague/non-answers, use a JD-relevant illustrative example they can adapt (hypothetical OK). For substantive answers, improve their text without inventing their biography.",
      "Never output refusal, apology-for-limitation, or 'cannot help' language in any field.",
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
          console.warn(`POST /api/interview/evaluate: model ${modelName} retry (${e?.status || e?.message || e})`);
          continue;
        }
        throw e;
      }
    }

    if (!result) {
      return res.status(502).json({
        error: "Could not evaluate answer.",
        details: String(lastErr?.message || lastErr || "Model unavailable"),
      });
    }

    let parsed;
    try {
      parsed = parseGeminiJsonText(result.response.text());
    } catch (e) {
      console.error("interview evaluate JSON parse error:", e);
      return res.status(502).json({
        error: "AI returned invalid data.",
        details: "Try again in a moment.",
      });
    }

    const clarity = clampScore1to7(parsed?.clarity);
    const structure = clampScore1to7(parsed?.structure);
    const impact = clampScore1to7(parsed?.impact);
    const roleAlignment = clampScore1to7(parsed?.roleAlignment);
    const feedback = typeof parsed?.feedback === "string" ? parsed.feedback.trim().slice(0, MAX_EVAL_FEEDBACK_CHARS) : "";
    const refinedAnswer = typeof parsed?.refinedAnswer === "string" ? parsed.refinedAnswer.trim().slice(0, MAX_EVAL_REFINED_CHARS) : "";

    if (!feedback || !refinedAnswer) {
      return res.status(502).json({
        error: "Incomplete evaluation.",
        details: "Try again.",
      });
    }

    let historyId = null;
    try {
      const hist = await InterviewHistory.create({
        userId: req.session.user.id,
        jobId: jobId.trim(),
        question: q,
        questionCategory,
        answer: a,
        clarity,
        structure,
        impact,
        roleAlignment,
        feedback,
        refinedAnswer,
      });
      historyId = hist._id.toString();
    } catch (persistErr) {
      console.error("InterviewHistory.create:", persistErr);
    }

    return res.json({
      historyId,
      clarity,
      structure,
      impact,
      roleAlignment,
      feedback,
      refinedAnswer,
      model: modelUsed,
    });
  } catch (err) {
    console.error("POST /api/interview/evaluate:", err);
    const msg = err?.message || String(err);
    return res.status(502).json({
      error: "Could not evaluate answer.",
      details: msg.length > 200 ? msg.slice(0, 200) + "…" : msg,
    });
  }
});

/**
 * GET /api/interview/history?jobId=optional
 * Returns past evaluate sessions for the signed-in user, newest first.
 */
router.get("/history", async (req, res) => {
  try {
    const rawJobId = req.query.jobId;
    const filter = { userId: req.session.user.id };

    if (rawJobId != null && String(rawJobId).trim() !== "") {
      const jid = String(rawJobId).trim();
      if (!mongoose.Types.ObjectId.isValid(jid)) {
        return res.status(400).json({
          error: "Invalid request.",
          details: "jobId must be a valid id when provided.",
        });
      }
      filter.jobId = jid;
    }

    const rows = await InterviewHistory.find(filter)
      .sort({ createdAt: -1 })
      .limit(100)
      .populate("jobId", "company role")
      .lean();

    /** Populated job is null/missing when the job was deleted — hide those sessions from the list. */
    const records = rows
      .filter((row) => row.jobId && typeof row.jobId === "object" && row.jobId._id)
      .map((row) => {
        const ans = String(row.answer || "");
        const preview =
          ans.length > ANSWER_PREVIEW_CHARS ? ans.slice(0, ANSWER_PREVIEW_CHARS) + "…" : ans;
        const j = row.jobId;
        const jobLabel = `${j.company} — ${j.role || ""}`.trim();
        return {
          id: row._id.toString(),
          jobId: j._id.toString(),
          jobLabel,
          category: row.questionCategory === "technical" ? "technical" : "behavioral",
          question: row.question,
          answerPreview: preview,
          clarity: row.clarity,
          structure: row.structure,
          impact: row.impact,
          roleAlignment: row.roleAlignment,
          createdAt: row.createdAt,
        };
      });

    return res.json({ records });
  } catch (err) {
    console.error("GET /api/interview/history:", err);
    return res.status(502).json({
      error: "Could not load history.",
      details: String(err?.message || err).slice(0, 200),
    });
  }
});

/**
 * GET /api/interview/summary
 * Lightweight analytics for the signed-in user (all saved attempts).
 */
router.get("/summary", async (req, res) => {
  try {
    const validJobIds = await Job.find({ userId: req.session.user.id }).distinct("_id");
    const rows = await InterviewHistory.find({
      userId: req.session.user.id,
      jobId: { $in: validJobIds },
    })
      .select("clarity structure impact roleAlignment")
      .lean();

    const n = rows.length;
    if (n === 0) {
      return res.json({
        totalAttempts: 0,
        averageClarity: null,
        averageStructure: null,
        averageImpact: null,
        averageRoleAlignment: null,
        weakestDimension: null,
        weakestDimensionLabel: null,
      });
    }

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
    const averageRoleAlignment = roundAverage1(sumR / n);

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

    return res.json({
      totalAttempts: n,
      averageClarity,
      averageStructure,
      averageImpact,
      averageRoleAlignment,
      weakestDimension: weakest.key,
      weakestDimensionLabel: DIMENSION_LABELS[weakest.key] || weakest.key,
    });
  } catch (err) {
    console.error("GET /api/interview/summary:", err);
    return res.status(502).json({
      error: "Could not load summary.",
      details: String(err?.message || err).slice(0, 200),
    });
  }
});

/**
 * GET /api/interview/history/:id
 * Full session for review (same user only).
 */
router.get("/history/:id", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "id must be a valid history id.",
      });
    }

    const row = await InterviewHistory.findOne({
      _id: id,
      userId: req.session.user.id,
    })
      .populate("jobId", "company role")
      .lean();

    if (!row) {
      return res.status(404).json({
        error: "Not found.",
        details: "No practice session with this id for your account.",
      });
    }

    const j = row.jobId;
    const jobLabel =
      j && typeof j === "object" && j.company
        ? `${j.company} — ${j.role || ""}`.trim()
        : "Job (deleted or unavailable)";

    return res.json({
      record: {
        id: row._id.toString(),
        jobId: j && typeof j === "object" && j._id ? j._id.toString() : String(row.jobId),
        jobLabel,
        category: row.questionCategory === "technical" ? "technical" : "behavioral",
        question: row.question,
        answer: row.answer,
        clarity: row.clarity,
        structure: row.structure,
        impact: row.impact,
        roleAlignment: row.roleAlignment,
        feedback: row.feedback,
        refinedAnswer: row.refinedAnswer,
        createdAt: row.createdAt,
      },
    });
  } catch (err) {
    console.error("GET /api/interview/history/:id:", err);
    return res.status(502).json({
      error: "Could not load session.",
      details: String(err?.message || err).slice(0, 200),
    });
  }
});

/**
 * DELETE /api/interview/history/:id
 */
router.delete("/history/:id", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        error: "Invalid request.",
        details: "id must be a valid history id.",
      });
    }

    const result = await InterviewHistory.deleteOne({
      _id: id,
      userId: req.session.user.id,
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({
        error: "Not found.",
        details: "No practice session with this id for your account.",
      });
    }

    return res.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/interview/history/:id:", err);
    return res.status(502).json({
      error: "Could not delete session.",
      details: String(err?.message || err).slice(0, 200),
    });
  }
});

module.exports = router;
