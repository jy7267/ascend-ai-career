/**
 * Shared username rules for signup, login, and profile claim.
 */

const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "root",
  "system",
  "support",
  "help",
  "api",
  "ascend",
  "null",
  "undefined",
  "me",
  "user",
]);

function normalizeUsername(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
}

function isValidUsername(u) {
  if (!u || u.length < 3 || u.length > 32) return false;
  if (!/^[a-z0-9_]+$/.test(u)) return false;
  if (u.includes("@")) return false;
  if (RESERVED_USERNAMES.has(u)) return false;
  return true;
}

/** Login: treat as email if it contains @, else username. */
function parseLoginIdentifier(raw) {
  const s = String(raw || "").trim();
  if (!s) return { kind: null, value: "" };
  if (s.includes("@")) {
    return { kind: "email", value: s.toLowerCase() };
  }
  return { kind: "username", value: normalizeUsername(s) };
}

module.exports = {
  RESERVED_USERNAMES,
  normalizeUsername,
  isValidUsername,
  parseLoginIdentifier,
};
