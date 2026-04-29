/**
 * Hybrid JD ↔ resume scoring: deterministic sub-scores from text + structure,
 * plus role fit derived from structured requirementFit rows (typically from Gemini).
 * Overall is a fixed weighted blend for stability across edits.
 */

const STOPWORDS = new Set(
  `the a an and or but if in on at to for of as is was are were be been being
  with by from into through during before after above below between under again
  further then once here there when where why how all both each few more most
  other some such no nor not only own same so than too very can will just should
  could would may might must shall this that these those it its our your their we
  you they he she her him my me us them who whom which what any about over also
  per via et al etc e.g i.e vs llc inc ltd corp company team role job work experience
  skills requirements responsibilities qualifications ability able strong excellent`
    .split(/\s+/)
    .filter(Boolean)
);

const IMPACT_RE =
  /\d+%|\$\s*[\d,.]+|[\d,]+\s*(?:k|m|b|million|billion|thousand)\b|\b\d{1,3}(?:,\d{3})+\b|\d+\s*(?:\+|x)\b|kpis?|q[1-4]|yoy|year[\s-]over[\s-]year/gi;
const IMPACT_VERBS =
  /\b(increased|decreased|reduced|grew|raised|cut|saved|delivered|improved|accelerated|scaled|launched|drove|led|owned|achieved|exceeded|hit|reached|optimized|streamlined|automated)\b/gi;

function normalizeText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9#+\s.%$]/gi, " ");
}

/** Unique significant tokens (length ≥ 3), stopwords removed. */
function significantTokens(text, max = 100) {
  const norm = normalizeText(text);
  const seen = new Set();
  const out = [];
  const re = /\b[a-z][a-z0-9#+]{2,}\b/g;
  let m;
  while ((m = re.exec(norm)) !== null) {
    const w = m[0];
    if (STOPWORDS.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
    if (out.length >= max) break;
  }
  return out;
}

function scoreKeywordMatch(jd, resumeText) {
  const jdTokens = [...new Set(significantTokens(jd, 140))];
  const resumeSet = new Set(significantTokens(resumeText, 4000));
  if (!jdTokens.length) return 45;
  let hits = 0;
  for (const t of jdTokens) {
    if (resumeSet.has(t)) hits += 1;
  }
  const coverage = hits / jdTokens.length;
  // Balanced: modest curve (between “too generous” and “too harsh”).
  const curved = Math.pow(coverage, 1.1);
  return Math.round(100 * Math.min(1, curved) * 0.97);
}

function scoreImpactEvidence(resumeText) {
  const t = String(resumeText || "");
  if (!t.trim()) return 0;
  let score = 16;
  const imp = t.match(IMPACT_RE);
  if (imp) score += Math.min(34, imp.length * 5);
  const verbs = t.match(IMPACT_VERBS);
  if (verbs) score += Math.min(18, verbs.length * 2);
  const lines = t.split(/\r?\n/).filter((l) => /^[-•*]\s*\S/.test(l.trim()));
  const metricLines = lines.filter((l) => /\d/.test(l)).length;
  score += Math.min(12, metricLines * 3);
  return Math.min(88, Math.round(score));
}

function scoreClarityStructure(resumeText) {
  const t = String(resumeText || "").trim();
  if (!t.length) return 0;
  let s = 0;
  if (/(^|\n)\s*#{1,3}\s+\S/m.test(t)) s += 24;
  else if (/\b(education|experience|skills|projects)\b/i.test(t)) s += 14;
  const bulletLines = t.split(/\r?\n/).filter((l) => /^[-•*]\s*\S/.test(l.trim())).length;
  s += Math.min(28, Math.round(bulletLines * 3.25));
  const words = t.split(/\s+/).filter(Boolean).length;
  if (words >= 120 && words <= 6000) s += 18;
  else if (words >= 60) s += 10;
  const paras = t.split(/\n\s*\n/).filter((p) => p.trim().length > 20).length;
  s += Math.min(14, paras * 2.5);
  return Math.min(86, Math.round(s));
}

/** Map structured rows to a stable 0–100 role alignment (expects fit: strong | partial | missing). */
function scoreRoleAlignment(requirementFit) {
  const rows = Array.isArray(requirementFit) ? requirementFit : [];
  const usable = rows.filter((r) => r && typeof r.requirement === "string" && r.requirement.trim());
  if (!usable.length) return 44;
  let sum = 0;
  for (const r of usable) {
    const fit = r.fit === "strong" ? "strong" : r.fit === "partial" ? "partial" : "missing";
    if (fit === "strong") sum += 94;
    else if (fit === "partial") sum += 50;
    else sum += 18;
  }
  let avg = sum / usable.length;
  const missingN = usable.filter((r) => {
    const f = r.fit === "strong" ? "strong" : r.fit === "partial" ? "partial" : "missing";
    return f === "missing";
  }).length;
  if (missingN > 0) avg -= Math.min(11, 2 + missingN * 1.6);
  return Math.max(0, Math.round(avg));
}

function titleOverlapBoost(jobRole, jobCompany, resumeText) {
  const r = normalizeText(resumeText);
  const parts = []
    .concat(significantTokens(jobRole || "", 12))
    .concat(significantTokens(jobCompany || "", 8));
  if (!parts.length) return 0;
  let hit = 0;
  for (const w of parts) {
    if (r.includes(w)) hit += 1;
  }
  return Math.min(6, Math.round((hit / parts.length) * 6));
}

/**
 * @param {object} opts
 * @param {string} opts.jd
 * @param {string} opts.resumeText
 * @param {Array<{requirement?: string, fit?: string, evidence?: string}>} opts.requirementFit
 * @param {string} [opts.jobRole]
 * @param {string} [opts.jobCompany]
 */
function computeTailorScores(opts) {
  const jd = String(opts.jd || "");
  const resumeText = String(opts.resumeText || "");
  const requirementFit = opts.requirementFit || [];

  const keywordMatch = scoreKeywordMatch(jd, resumeText);
  let roleAlignment = scoreRoleAlignment(requirementFit);
  const titleBoost = titleOverlapBoost(opts.jobRole, opts.jobCompany, resumeText);
  roleAlignment = Math.min(100, roleAlignment + titleBoost);
  const impactEvidence = scoreImpactEvidence(resumeText);
  const clarityStructure = scoreClarityStructure(resumeText);

  const wKw = 0.26;
  const wRole = 0.34;
  const wImpact = 0.22;
  const wClear = 0.18;

  let overall = Math.round(
    wKw * keywordMatch + wRole * roleAlignment + wImpact * impactEvidence + wClear * clarityStructure
  );
  // Light calibration: slightly below raw blend so exceptional scores stay rare.
  overall = Math.max(0, Math.min(100, Math.round(overall * 0.975)));

  const summaryLine = [
    `Balanced hybrid scoring: Keyword match ${keywordMatch} (JD↔resume overlap with a moderate curve),`,
    `Role alignment ${roleAlignment} (JD requirement rows; missing rows still reduce the average${titleBoost ? "; small title/company overlap boost" : ""}),`,
    `Impact evidence ${impactEvidence} (metrics and outcome verbs; capped),`,
    `Clarity / structure ${clarityStructure} (sections, bullets, length).`,
    `Overall ${overall}/100 = weighted blend (${Math.round(wKw * 100)}% / ${Math.round(wRole * 100)}% / ${Math.round(wImpact * 100)}% / ${Math.round(wClear * 100)}%) then ×0.975 calibration.`,
  ].join(" ");

  return {
    keywordMatch,
    roleAlignment,
    impactEvidence,
    clarityStructure,
    overall,
    weights: { keywordMatch: wKw, roleAlignment: wRole, impactEvidence: wImpact, clarityStructure: wClear },
    methodology: "hybrid-v2-balanced",
    summaryLine,
  };
}

module.exports = {
  computeTailorScores,
  scoreKeywordMatch,
  scoreImpactEvidence,
  scoreClarityStructure,
  scoreRoleAlignment,
};

