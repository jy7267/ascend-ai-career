# Ascend — AI Career Command Center

**Ascend** is an AI-powered career operating system that unifies the full job search lifecycle in one place. Instead of stitching together LinkedIn, spreadsheets, note apps, and ad‑hoc ChatGPT sessions, Ascend connects **job tracking**, **resume optimization**, **interview practice**, **story and flashcard prep**, and **post-interview reflection** into a single **closed-loop** workflow—so every round of practice makes the next one sharper.

Final project for a **Generative AI and Social Media** course.

---

## 1. Project Overview

Ascend treats a job search like a product: track opportunities, tailor materials to each role, rehearse with AI that scores and coaches you, capture durable “career memory” (STAR stories and flashcards), and close the loop with structured replay and insights after real interviews. The goal is not a prettier spreadsheet—it is a **repeatable system** where data, narrative, and generative AI reinforce one another across sessions.

---

## 2. Why This Project Matters

Traditional tooling fragments the workflow: pipeline in one tab, resume edits in another, mock interviews in a chat window, and lessons learned lost in scattered notes. Ascend is built on a different premise: **the same job context should flow from application → resume → interview → prep library → reflection**, so the model and the user always share the same target role, company signal, and history of attempts. That continuity is what turns a tracker into an **operating system**—and where generative AI adds the most value (tailoring, evaluation, coaching) without losing human judgment.

---

## 3. Core Features

### Dashboard
- Career command center: profile, target roles, and pipeline at a glance  
- Job search summary and pipeline visualization  
- Recommended next steps and AI-assisted focus for practice  

### Jobs
- Add and manage applications with company, role, job description, status, recruiter notes, and next steps  
- Pipeline stages: saved → applied → interview → rejected → offer  

### Resume
- Workspace with structured profile building  
- Import and parse resume files  
- AI-assisted bullet refinement  
- Tailor content to **saved jobs** using real job descriptions  
- Match analysis: gaps, suggested focus areas, tailored bullet ideas  

### Interview
- Behavioral and technical questions grounded in **saved jobs**  
- Submit answers for AI evaluation with structured dimensions: **Clarity**, **Structure**, **Impact**, **Role Alignment**  
- Coach-style feedback and refined answer drafts  
- Practice history; promote refined answers into the Story Library  
- Generate flashcards from interview sessions  

### Preparation Hub
- **Story Library** for reusable STAR-style narratives  
- **Flashcards** for high-frequency prep  
- Save stories from Resume and Interview flows  
- Long-term personal career memory that compounds over time  

### Replay & Insights
- Post-interview reflection tied to your pipeline  
- Weak-dimension analysis across attempts  
- Pattern identification in prep vs. performance  
- AI coaching notes and “what-if” strategy hints  
- Feedback loops back into the next interview cycle  

---

## 4. System Workflow

```
Jobs → Resume → Interview → Preparation Hub → Replay & Insights → (stronger) next cycle
```

Each stage consumes and enriches shared context: job posts inform resume tailoring and question generation; interview outputs become stories and cards; replay turns field experience into the next practice plan.

---

## 5. Tech Stack

| Layer | Choice |
|--------|--------|
| **UI** | Server-rendered **EJS** templates + **Express** layouts; client-side behavior in `public/js/` |
| **Backend** | **Node.js** + **Express** (REST APIs under `/api/*`, pages via `routes/web.js`) |
| **Database** | **MongoDB** (recommended: **MongoDB Atlas**) via **Mongoose** |
| **AI** | **Google Gemini** (`@google/generative-ai`) |
| **Auth / session** | **express-session** (cookie-based sessions) |
| **Deployment** | Local development; structured for **Render** (or similar Node hosts) |

> **Note:** The user interface is not a separate React SPA in this repository—the app is intentionally a **tight Express + EJS + API** architecture for fast iteration and simple deployment while still delivering a full product-style experience.

---

## 6. Installation Guide

**Prerequisites**
- **Node.js** (LTS recommended, e.g. 20.x)
- **npm**
- A **MongoDB Atlas** cluster (or compatible MongoDB URI)
- A **Google AI Studio / Gemini API** key

**Steps**

```bash
git clone <your-repo-url>
cd final_project
npm install
```

Copy environment configuration (see next section), then run:

```bash
npm run dev    # development with nodemon
# or
npm start      # production-style single process
```

Open **http://localhost:3000** (or the port set in `.env`).

---

## 7. Environment Variables Setup

Create a `.env` file in the project root (never commit real secrets). The app loads it via `dotenv` in `server.js`.

Quick start:

```bash
cp .env.example .env
```

Then replace placeholder values in `.env` with your real credentials.

| Variable | Required | Description |
|----------|----------|-------------|
| `MONGODB_URI` | **Yes** | MongoDB connection string (Atlas or local) |
| `SESSION_SECRET` | Strongly recommended | Long random string used to sign session cookies |
| `PORT` | Optional | HTTP port (default **3000**) |
| `GEMINI_API_KEY` | **Yes** for AI features | Google Gemini API key |
| `GEMINI_MODEL` | Optional | Preferred model id; app may fall back if unavailable |

Example shape (use your own values):

```env
MONGODB_URI=mongodb+srv://USER:PASSWORD@CLUSTER.mongodb.net/?appName=Ascend
SESSION_SECRET=<long-random-string>
PORT=3000
GEMINI_API_KEY=<your-key>
# GEMINI_MODEL=gemini-2.5-flash-lite
```

---

## 8. MongoDB Setup

1. Create a cluster in **[MongoDB Atlas](https://www.mongodb.com/cloud/atlas)** (free tier is fine).  
2. Create a database user with read/write access.  
3. Under **Network Access**, allow your machine’s IP (for development you may temporarily allow broader ranges—understand the security tradeoff).  
4. Click **Connect → Drivers** and copy the **connection string**.  
5. Replace `<password>` (and optionally set `dbName` in the URI path if you use one).  
6. Set `MONGODB_URI` in `.env`.  

The app connects on startup (`config/db.js`); if the URI is missing or the cluster rejects the connection, the server will exit with a clear error—fix Atlas IP allowlist or credentials before retrying.

---

## 9. Gemini API Setup

1. Open **[Google AI Studio](https://aistudio.google.com/)** (or your Google Cloud AI setup).  
2. Create an API key with access to Gemini models.  
3. Set `GEMINI_API_KEY` in `.env`.  
4. Optionally set `GEMINI_MODEL` to pin a preferred model; the codebase may try fallbacks if a model id returns 404/503.  

Resume suggestions, interview generation/evaluation, stories, flashcards, and replay insights depend on this key.

---

## 10. How to Run Frontend and Backend

This project runs as **one Node process**:

- **Backend:** Express handles routing, sessions, and `/api/*` JSON endpoints.  
- **Frontend:** EJS views in `views/` render HTML; **CSS/JS** live in `public/`.  

There is no separate `npm run client` step.

```bash
npm run dev
```

Health check (no auth):

```bash
curl http://localhost:3000/api/health
# {"ok":true}
```

---

## 11. Folder Structure

```
final_project/
├── server.js              # App entry: middleware, routes, listen
├── config/
│   └── db.js              # Mongoose connection
├── middleware/            # Route guards (e.g. auth for pages)
├── models/                # Mongoose schemas (User, Job, Story, etc.)
├── routes/
│   ├── web.js             # HTML pages (landing, dashboard, jobs, …)
│   ├── auth.js            # Auth API + helpers
│   ├── jobs.js            # Jobs API
│   ├── profile.js
│   ├── resumeApi.js
│   ├── interviewApi.js
│   ├── storiesApi.js
│   ├── flashcardsApi.js
│   ├── dashboardApi.js
│   └── replayApi.js
├── lib/                   # Shared AI helpers, parsing, scoring utilities
├── views/                 # EJS templates + layouts
├── public/
│   ├── css/
│   └── js/                # Page-specific client scripts
├── scripts/               # Maintenance scripts (e.g. user diagnostics)
├── package.json
├── nodemon.json
└── .env                   # Local secrets (gitignored)
```

---

## 12. Demo Walkthrough

1. **Sign up / log in** — establish a session-backed account.  
2. **Jobs** — add a role with full job description and move it through pipeline stages.  
3. **Resume** — import or edit your resume; run AI refinement; **tailor to a saved job** and review match analysis.  
4. **Interview** — generate questions from a job; submit answers; read scores and coaching; save strong answers as **stories** or **flashcards**.  
5. **Preparation Hub** — curate stories and drill flashcards.  
6. **Replay & Insights** — after interviews, use replay to see weak dimensions and targeted next steps.  
7. **Dashboard** — confirm the loop: pipeline + recommendations reflect your latest activity.  

---

## 13. Future Improvements

- Production-grade **session store** (e.g. Redis or Mongo) instead of the default memory store  
- **OAuth** (Google/GitHub) for faster onboarding  
- **Email / calendar** hooks for interview reminders  
- Richer **analytics** on practice streaks and dimension trends over time  
- **Optional React** (or similar) SPA layer while keeping the same `/api/*` contract  
- **Automated tests** for critical API flows and AI fallbacks  

---

## 14. Final Project Context

This project demonstrates how **generative AI** can be embedded responsibly in a **social and professional** workflow: not as a generic chat box, but as scoring, coaching, and synthesis tied to **structured user data** (jobs, resumes, answers, reflections). Ascend is framed as coursework in **Generative AI and Social Media** because it engages how people present themselves, prepare for high-stakes conversations, and iterate on identity and narrative online—while keeping agency, traceability, and a clear human-in-the-loop path.

---

## License

ISC (see `package.json`).  

---

**Ascend** — *from scattered tools to a single career command center.*
