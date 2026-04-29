/**
 * Shared instructions: encourage staged internal reasoning without exposing raw chain-of-thought.
 * Append to systemInstruction (or leading user blocks) for all Gemini calls.
 */
function outputDisciplineBlock() {
  return [
    "Internal reasoning: Before the visible answer, work through the task in clear mental stages (understand inputs, extract constraints, compare evidence, check for gaps or hallucination risk, then finalize).",
    "Output contract: Only emit fields defined by the schema or prompt. Do not include scratch work, deliberation logs, or process narration.",
    "Never use labels like \"Step 1\", \"Step 2\", \"Let's think step by step\", \"First I will\", or \"My reasoning process:\" in any user-facing string.",
    "If the schema includes reasoningSummary (or similar), keep it to at most 3 short sentences: plain language, no numbered lists, no chain-of-thought dump.",
  ].join(" ");
}

module.exports = { outputDisciplineBlock };
