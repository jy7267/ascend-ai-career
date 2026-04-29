/**
 * Authentication routes: signup, login, logout.
 * Login state is tracked with express-session (configured in server.js).
 */
const express = require("express");
const User = require("../models/User");
const { normalizeUsername, isValidUsername, parseLoginIdentifier } = require("../lib/username");

const router = express.Router();

/**
 * Middleware: blocks requests that do not have a logged-in user in the session.
 * Attach to routes that should only work after login (e.g. dashboard).
 */
function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({ error: "You must be logged in to access this resource." });
  }
  next();
}

/**
 * POST /api/auth/signup
 * Body: { email, password, username }
 * Creates a new user; password is hashed by the User model before save.
 */
router.post("/signup", async (req, res) => {
  try {
    const { email, password, username } = req.body;

    if (!email || !password || !username) {
      return res.status(400).json({ error: "Email, username, and password are required." });
    }

    const u = normalizeUsername(username);
    if (!isValidUsername(u)) {
      return res.status(400).json({
        error: "Invalid username.",
        details:
          "Use 3–32 characters: letters, numbers, and underscores only. No spaces or reserved words.",
      });
    }

    const user = await User.create({ email, password, username: u });
    return res.status(201).json({
      message: "Account created.",
      user: { id: user._id.toString(), email: user.email, username: user.username },
    });
  } catch (err) {
    if (err.code === 11000) {
      const kv = err.keyValue || {};
      if (kv.username != null) {
        return res.status(409).json({ error: "This username is already taken." });
      }
      if (kv.email != null) {
        return res.status(409).json({ error: "An account with this email already exists." });
      }
      return res.status(409).json({ error: "An account with this email or username already exists." });
    }
    if (err.name === "ValidationError") {
      return res.status(400).json({ error: "Invalid signup data.", details: err.message });
    }
    console.error(err);
    return res.status(500).json({ error: "Could not create account." });
  }
});

/**
 * POST /api/auth/login
 * Body: { password, login? | email? } — `login` is preferred: email or username.
 * Verifies credentials and stores basic user info on the session.
 */
router.post("/login", async (req, res) => {
  try {
    const password = req.body.password;
    const rawId = (req.body.login ?? req.body.email ?? "").trim();

    if (!rawId || !password) {
      return res.status(400).json({ error: "Email or username, and password, are required." });
    }

    const { kind, value } = parseLoginIdentifier(rawId);
    if (!value) {
      return res.status(400).json({ error: "Enter your email or username." });
    }

    let user = null;
    if (kind === "email") {
      user = await User.findOne({ email: value });
    } else {
      user = await User.findOne({ username: value });
    }

    if (!user) {
      return res.status(401).json({ error: "Invalid email/username or password." });
    }

    const match = await user.comparePassword(password);
    if (!match) {
      return res.status(401).json({ error: "Invalid email/username or password." });
    }

    req.session.user = {
      id: user._id.toString(),
      email: user.email,
      username: user.username || "",
    };

    return res.json({
      message: "Logged in.",
      user: req.session.user,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Could not log in." });
  }
});

/**
 * POST /api/auth/logout
 * Ends the session on the server (and clears the session cookie).
 */
router.post("/logout", (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: "Could not log out." });
    }
    res.clearCookie("connect.sid"); // default cookie name for express-session
    return res.json({ message: "Logged out." });
  });
});

module.exports = router;
module.exports.requireAuth = requireAuth;
