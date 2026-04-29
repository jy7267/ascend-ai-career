/**
 * Parse JSON from Gemini generateContent text().
 * Even with responseMimeType: application/json, responses may include a BOM,
 * markdown fences (```json), or stray text before the first object.
 */
function parseGeminiJsonText(raw) {
  let s = raw == null ? "" : String(raw).trim();
  if (!s) {
    const err = new SyntaxError("Empty model response");
    throw err;
  }
  s = s.replace(/^\uFEFF/, "");
  if (s.startsWith("```")) {
    s = s.replace(/^```(?:json)?\s*/i, "");
    const fenceEnd = s.lastIndexOf("```");
    if (fenceEnd !== -1) {
      s = s.slice(0, fenceEnd).trim();
    } else {
      s = s.replace(/\s*```\s*$/m, "").trim();
    }
  }
  const tryParse = (chunk) => JSON.parse(chunk);
  try {
    return tryParse(s);
  } catch (e1) {
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return tryParse(s.slice(start, end + 1));
      } catch (e2) {
        e2.message = `JSON parse failed: ${e2.message}`;
        throw e2;
      }
    }
    throw e1;
  }
}

module.exports = { parseGeminiJsonText };
