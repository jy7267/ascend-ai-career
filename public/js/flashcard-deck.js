/**
 * Preparation Hub — Flashcards: filters, deck navigation, flip, generate from story / interview / replay.
 */
(function () {
  "use strict";

  var SOURCE_LABELS = { story: "Story", interview: "Interview", replay: "Replay" };
  var CATEGORY_LABELS = {
    teamwork: "Teamwork",
    leadership: "Leadership",
    conflict: "Conflict",
    failure: "Failure",
    impact: "Impact",
    all: "All categories",
  };

  var filtered = [];
  var index = 0;
  var showingBack = false;

  function $(id) {
    return document.getElementById(id);
  }

  function setStatus(msg, isErr) {
    var el = $("fc-status");
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
    el.classList.toggle("text-danger", !!isErr);
  }

  function buildQuery() {
    var p = new URLSearchParams();
    var cat = ($("fc-filter-category") && $("fc-filter-category").value) || "";
    if (cat) p.set("category", cat);
    var st = ($("fc-filter-source") && $("fc-filter-source").value) || "";
    if (st) p.set("sourceType", st);
    var job = ($("fc-filter-job") && $("fc-filter-job").value) || "";
    if (job) p.set("relatedJobId", job);
    return p.toString();
  }

  async function loadFlashcards() {
    if (!$("fc-deck-root")) return;
    setStatus("");
    $("fc-deck-inner") && ($("fc-deck-inner").hidden = true);
    $("fc-empty-state") && ($("fc-empty-state").hidden = true);
    $("fc-loading") && ($("fc-loading").hidden = false);
    try {
      var qs = buildQuery();
      var r = await fetch("/api/flashcards" + (qs ? "?" + qs : ""), { credentials: "same-origin" });
      var data = {};
      try {
        data = await r.json();
      } catch (_) {}
      if (!r.ok) {
        setStatus((data && data.details) || data.error || "Could not load flashcards.", true);
        filtered = [];
        renderDeck();
        return;
      }
      filtered = data.flashcards || [];
      index = 0;
      showingBack = false;
      renderDeck();
    } catch (e) {
      setStatus("Network error.", true);
      filtered = [];
      renderDeck();
    } finally {
      if ($("fc-loading")) $("fc-loading").hidden = true;
    }
  }

  function renderDeck() {
    var empty = $("fc-empty-state");
    var inner = $("fc-deck-inner");
    if (!empty || !inner) return;

    if (!filtered.length) {
      empty.hidden = false;
      inner.hidden = true;
      return;
    }

    empty.hidden = true;
    inner.hidden = false;

    var fc = filtered[index];
    var meta = $("fc-meta");
    if (meta) {
      meta.textContent = [
        CATEGORY_LABELS[fc.category] || fc.category,
        SOURCE_LABELS[fc.sourceType] || fc.sourceType,
        fc.relatedRole || "",
      ]
        .filter(Boolean)
        .join(" · ");
    }

    var ft = $("fc-front-text");
    var bt = $("fc-back-text");
    if (ft) ft.textContent = fc.front || "";
    if (bt) bt.textContent = fc.back || "";

    showingBack = false;
    syncFlipFaces();

    var ctr = $("fc-counter");
    if (ctr) ctr.textContent = String(index + 1) + " / " + String(filtered.length);

    var del = $("fc-delete");
    if (del) del.disabled = false;
  }

  function syncFlipFaces() {
    var front = $("fc-face-front");
    var back = $("fc-face-back");
    var btn = $("fc-flip-btn");
    if (front) front.hidden = showingBack;
    if (back) back.hidden = !showingBack;
    if (btn) btn.textContent = showingBack ? "Show front" : "Flip to back";
  }

  async function populateJobFilters() {
    var sel = $("fc-filter-job");
    var selReplay = $("fc-gen-replay-job");
    if (!sel && !selReplay) return;
    try {
      var r = await fetch("/api/jobs", { credentials: "same-origin" });
      var data = {};
      try {
        data = await r.json();
      } catch (_) {}
      var jobs = data.jobs || [];
      if (sel) {
        var v = sel.value;
        sel.innerHTML = '<option value="">All jobs</option>';
        jobs.forEach(function (j) {
          var o = document.createElement("option");
          o.value = j.id;
          o.textContent = (j.company || "") + " — " + (j.role || "");
          sel.appendChild(o);
        });
        if (v) sel.value = v;
      }
      if (selReplay) {
        var v2 = selReplay.value;
        selReplay.innerHTML = '<option value="">Select job…</option>';
        jobs.forEach(function (j) {
          var o = document.createElement("option");
          o.value = j.id;
          o.textContent = (j.company || "") + " — " + (j.role || "");
          selReplay.appendChild(o);
        });
        if (v2) selReplay.value = v2;
      }
    } catch (_) {}
  }

  async function populateStoryGenSelect() {
    var sel = $("fc-gen-story-select");
    if (!sel) return;
    try {
      var r = await fetch("/api/stories", { credentials: "same-origin" });
      var data = {};
      try {
        data = await r.json();
      } catch (_) {}
      var stories = data.stories || [];
      sel.innerHTML = '<option value="">Select a story…</option>';
      stories.forEach(function (s) {
        var o = document.createElement("option");
        o.value = s.id;
        o.textContent = (s.title || "Untitled").slice(0, 80);
        sel.appendChild(o);
      });
    } catch (_) {}
  }

  async function populateInterviewGenSelect() {
    var sel = $("fc-gen-interview-select");
    if (!sel) return;
    try {
      var r = await fetch("/api/interview/history", { credentials: "same-origin" });
      var data = {};
      try {
        data = await r.json();
      } catch (_) {}
      var rec = data.records || [];
      sel.innerHTML = '<option value="">Select a practice session…</option>';
      rec.forEach(function (x) {
        var o = document.createElement("option");
        o.value = x.id;
        var pr = (x.answerPreview || "").replace(/\s+/g, " ").trim().slice(0, 60);
        o.textContent = (x.jobLabel || "Job") + " · " + (pr || "Session");
        sel.appendChild(o);
      });
    } catch (_) {}
  }

  async function postGenerate(body) {
    setStatus("Generating…", false);
    try {
      var r = await fetch("/api/flashcards", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      var data = {};
      try {
        data = await r.json();
      } catch (_) {}
      if (!r.ok) {
        setStatus((data && data.details) || data.error || "Could not create flashcard.", true);
        return;
      }
      setStatus("Flashcard added.", false);
      setTimeout(function () {
        setStatus("", false);
      }, 2500);
      await loadFlashcards();
    } catch (e) {
      setStatus("Network error.", true);
    }
  }

  function wire() {
    $("fc-apply-filters") &&
      $("fc-apply-filters").addEventListener("click", function () {
        loadFlashcards();
      });
    $("fc-refresh-deck") &&
      $("fc-refresh-deck").addEventListener("click", function () {
        loadFlashcards();
      });

    $("fc-flip-btn") &&
      $("fc-flip-btn").addEventListener("click", function () {
        if (!filtered.length) return;
        showingBack = !showingBack;
        syncFlipFaces();
      });

    $("fc-prev") &&
      $("fc-prev").addEventListener("click", function () {
        if (!filtered.length) return;
        index = (index - 1 + filtered.length) % filtered.length;
        showingBack = false;
        renderDeck();
      });
    $("fc-next") &&
      $("fc-next").addEventListener("click", function () {
        if (!filtered.length) return;
        index = (index + 1) % filtered.length;
        showingBack = false;
        renderDeck();
      });

    $("fc-delete") &&
      $("fc-delete").addEventListener("click", async function () {
        if (!filtered.length) return;
        var id = filtered[index].id;
        if (!confirm("Delete this flashcard?")) return;
        try {
          var r = await fetch("/api/flashcards/" + encodeURIComponent(id), {
            method: "DELETE",
            credentials: "same-origin",
          });
          if (!r.ok) {
            var d = {};
            try {
              d = await r.json();
            } catch (_) {}
            setStatus((d && d.error) || "Delete failed.", true);
            return;
          }
          if (index >= filtered.length - 1) index = Math.max(0, index - 1);
          await loadFlashcards();
        } catch (e) {
          setStatus("Network error.", true);
        }
      });

    $("fc-gen-story-btn") &&
      $("fc-gen-story-btn").addEventListener("click", function () {
        var sid = ($("fc-gen-story-select") && $("fc-gen-story-select").value) || "";
        if (!sid) {
          setStatus("Choose a story first.", true);
          return;
        }
        postGenerate({ generateFrom: "story", storyId: sid });
      });

    $("fc-gen-interview-btn") &&
      $("fc-gen-interview-btn").addEventListener("click", function () {
        var hid = ($("fc-gen-interview-select") && $("fc-gen-interview-select").value) || "";
        if (!hid) {
          setStatus("Choose a practice session first.", true);
          return;
        }
        postGenerate({ generateFrom: "interview", historyId: hid });
      });

    $("fc-gen-replay-btn") &&
      $("fc-gen-replay-btn").addEventListener("click", function () {
        var jid = ($("fc-gen-replay-job") && $("fc-gen-replay-job").value) || "";
        if (!jid) {
          setStatus("Choose a job for replay-based flashcard.", true);
          return;
        }
        postGenerate({ generateFrom: "replay", jobId: jid });
      });

    document.addEventListener("flashcards:refresh", function () {
      loadFlashcards();
      populateStoryGenSelect();
      populateInterviewGenSelect();
    });
  }

  if ($("fc-deck-root")) {
    wire();
    populateJobFilters().then(function () {
      return Promise.all([populateStoryGenSelect(), populateInterviewGenSelect(), loadFlashcards()]);
    });
  }
})();
