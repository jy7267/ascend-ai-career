/**
 * Language consistency for Gemini calls. The exact sentence GEMINI_LANGUAGE_MATCH
 * must appear in every systemInstruction (and reinforced in user prompts where useful).
 */

const GEMINI_LANGUAGE_MATCH = "Respond in the same language as the input.";

/** Interview: question text should match the job description language. */
function interviewQuestionLanguageRules() {
  return [
    GEMINI_LANGUAGE_MATCH,
    "For this task, the input that sets language is the job description (and the company/role fields above it). Write the interview question in that language only.",
    "Do not mix languages or scripts in the question string unless the JD itself does so; prefer one consistent language.",
  ].join("\n");
}

/** Interview: feedback + refinedAnswer match the Q&A language (English↔English, Chinese↔Chinese). */
function interviewEvaluateLanguageRules() {
  return [
    GEMINI_LANGUAGE_MATCH,
    "Infer the output language from ### Interview question and ### Candidate answer together. If both are English, write feedback and refinedAnswer only in English. If both are Chinese (简体 or 繁體), write only in Chinese. If one is English and one Chinese, follow the candidate answer language.",
    "Do not translate into a third language. Keep each of feedback and refinedAnswer in one language only—no mixed Chinese/English in the same field unless a proper noun requires it.",
  ].join("\n");
}

/** Resume parse: structured strings follow the resume text. */
function resumeParseStructureLanguageRules() {
  return [
    GEMINI_LANGUAGE_MATCH,
    "For this task, the input is the resume text. Every extracted string value in the JSON must stay in the same language as the source (names and proper nouns as given).",
    "Do not translate the candidate's wording into another language; preserve language consistency across all free-text fields.",
  ].join("\n");
}

/** Resume AI rewrite: revised text follows the passage being edited. */
function resumeAiRewriteLanguageRules() {
  return [
    GEMINI_LANGUAGE_MATCH,
    "For this task, the input that sets language is the ### Resume text or ### Text block—not the instruction. revisedText and editorNote must match that language.",
    "Do not mix languages in revisedText or editorNote.",
  ].join("\n");
}

/** Resume vs JD suggestions: narratives follow the resume. */
function resumeSuggestLanguageRules() {
  return [
    GEMINI_LANGUAGE_MATCH,
    "For this task, the input that sets language is the candidate resume (### Candidate resume). All explanatory prose—jobSummary, compatibilityExplanation, jdKeyRequirements, requirementFit notes, missingEmphasis, revisedBullets, reasoningSummary, etc.—must be in that language.",
    "If the JD uses another language, paraphrase JD-derived points into the resume language so the response stays in one language. Keep schema enum tokens (e.g. strong, partial, missing) exactly as defined.",
  ].join("\n");
}

/** Replay insights: JD is the reference (no user essay). */
function coachingReplayInsightsLanguageRules() {
  return [
    GEMINI_LANGUAGE_MATCH,
    "For this task, the input that sets language is the job description (### Job description) and the role fields. Write all narrative strings in that language.",
    "Use one language consistently; avoid mixing languages unless the JD itself mixes them.",
  ].join("\n");
}

/** Story Library: derive structured stories from resume/interview text. */
function storyLibraryLanguageRules() {
  return [
    GEMINI_LANGUAGE_MATCH,
    "For this task, the input that sets language is ### Source material (and any role context). Every narrative field in the JSON must use that language.",
    "Do not mix languages within a field unless the source does for proper nouns.",
  ].join("\n");
}

/** Flashcards: front/back follow source material language. */
function flashcardLanguageRules() {
  return [
    GEMINI_LANGUAGE_MATCH,
    "For this task, the input that sets language is the source block below (question, story, JD, etc.). front and back must use that language.",
    "Keep front as a single prompt; back as tight rehearsal content—no markdown headings in JSON values.",
  ].join("\n");
}

module.exports = {
  GEMINI_LANGUAGE_MATCH,
  interviewQuestionLanguageRules,
  interviewEvaluateLanguageRules,
  resumeParseStructureLanguageRules,
  resumeAiRewriteLanguageRules,
  resumeSuggestLanguageRules,
  coachingReplayInsightsLanguageRules,
  storyLibraryLanguageRules,
  flashcardLanguageRules,
};
