/**
 * Main entry point for the AI job search agent API + server-rendered product UI (EJS).
 * API routes stay under /api/*; HTML lives in views/ + public/.
 */
require("dotenv").config();

const path = require("path");
const express = require("express");
const session = require("express-session");
const expressLayouts = require("express-ejs-layouts");

const connectDB = require("./config/db");
const authRoutes = require("./routes/auth");
const jobRoutes = require("./routes/jobs");
const profileRoutes = require("./routes/profile");
const resumeApiRoutes = require("./routes/resumeApi");
const interviewApiRoutes = require("./routes/interviewApi");
const replayApiRoutes = require("./routes/replayApi");
const storiesApiRoutes = require("./routes/storiesApi");
const flashcardsApiRoutes = require("./routes/flashcardsApi");
const dashboardApiRoutes = require("./routes/dashboardApi");
const webRoutes = require("./routes/web");
const requireAuth = authRoutes.requireAuth;

const app = express();

/* Large resumes + AI story payloads exceed the default ~100kb limit and yield non-JSON error responses. */
app.use(express.json({ limit: "5mb" }));

/**
 * Session middleware: issues a cookie and stores session data server-side (memory store by default).
 * For production you would plug in a store (e.g. connect-mongo) and set secure cookies behind HTTPS.
 */
app.use(
  session({
    secret: process.env.SESSION_SECRET || "dev-only-change-me",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
    },
  })
);

// Static assets (CSS, JS) for the EJS UI
app.use(express.static(path.join(__dirname, "public")));

// EJS views + default layout for authenticated app pages
app.set("views", path.join(__dirname, "views"));
app.set("view engine", "ejs");
app.use(expressLayouts);
app.set("layout", "layouts/app");

// HTML: landing, auth, dashboard, jobs, resume, interview, preparation, replay; GET /api/replay/:jobId
app.use(webRoutes);

// Auth endpoints under /api/auth
app.use("/api/auth", authRoutes);

// Jobs API: all routes require an active session (requireAuth).
app.use("/api/jobs", requireAuth, jobRoutes);

// Profile (target roles, resume flag) for the signed-in user.
app.use("/api/profile", requireAuth, profileRoutes);

// Resume: saved draft (GET/PUT /api/resume/draft), PDF download, extract-text, Gemini suggest
app.use("/api/resume", requireAuth, resumeApiRoutes);

// Interview practice: question + latest + POST /api/interview/evaluate
app.use("/api/interview", requireAuth, interviewApiRoutes);

// Replay / per-job insights (GET /api/replay/:jobId)
app.use("/api/replay", requireAuth, replayApiRoutes);

// Story Library (CRUD + AI transform / improve)
app.use("/api/stories", requireAuth, storiesApiRoutes);

// Flashcards (CRUD + AI generation from story / interview / replay)
app.use("/api/flashcards", requireAuth, flashcardsApiRoutes);

// Dashboard summary JSON (GET /api/dashboard/data) — matches SSR dashboard payload
app.use("/api/dashboard", requireAuth, dashboardApiRoutes);

// Simple health check (no auth)
app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;

connectDB()
  .then(() => {
    const server = app.listen(PORT, () => {
      console.log(`Server listening on http://localhost:${PORT}`);
    });
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        console.error(`Port ${PORT} is already in use. Stop the other process (or run: lsof -ti :${PORT} | xargs kill -9) then try again.`);
      } else {
        console.error("Server error:", err);
      }
      process.exit(1);
    });
  })
  .catch((err) => {
    console.error("Failed to start:", err.message);
    process.exit(1);
  });
