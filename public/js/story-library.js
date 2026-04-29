/**
 * Preparation Hub — Story Library: load, group, edit, delete, AI improve, practice link.
 */
(function () {
  "use strict";

  var CATEGORY_ORDER = ["teamwork", "leadership", "conflict", "failure", "impact"];
  var CATEGORY_LABELS = {
    teamwork: "Teamwork",
    leadership: "Leadership",
    conflict: "Conflict",
    failure: "Failure",
    impact: "Impact",
  };
  var SOURCE_LABELS = { resume: "Resume", interview: "Interview", replay: "Replay" };

  var storiesCache = [];
  var editingId = null;
  var improvingId = null;

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showStoryError(msg) {
    var el = $("story-library-error");
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
  }

  function showStoryBanner(msg, isErr) {
    var el = $("story-sl-banner");
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
    el.classList.remove("text-danger", "text-muted");
    el.classList.add(isErr ? "text-danger" : "text-muted");
    if (msg && !isErr) {
      setTimeout(function () {
        el.hidden = true;
        el.textContent = "";
      }, 5000);
    }
  }

  async function loadStories() {
    var root = $("story-library-root");
    var empty = $("story-library-empty");
    if (!root) return;
    showStoryError("");
    if (empty) empty.hidden = true;
    root.innerHTML = '<p class="text-muted text-small sl-loading">Loading stories…</p>';
    try {
      var r = await fetch("/api/stories", { credentials: "same-origin" });
      var data = {};
      try {
        data = await r.json();
      } catch (_) {}
      if (!r.ok) {
        showStoryError((data && data.details) || data.error || "Could not load stories.");
        root.innerHTML = "";
        if (empty) empty.hidden = false;
        return;
      }
      storiesCache = data.stories || [];
      if (empty) empty.hidden = storiesCache.length > 0;
      renderStoryLibrary();
    } catch (e) {
      showStoryError("Network error.");
      root.innerHTML = "";
    }
  }

  function groupStories(list) {
    var map = {};
    CATEGORY_ORDER.forEach(function (c) {
      map[c] = [];
    });
    (list || []).forEach(function (s) {
      var c = s.category;
      if (!map[c]) c = "impact";
      map[c].push(s);
    });
    return map;
  }

  function renderStoryLibrary() {
    var root = $("story-library-root");
    if (!root) return;
    root.innerHTML = "";
    if (!storiesCache.length) {
      return;
    }
    var grouped = groupStories(storiesCache);
    CATEGORY_ORDER.forEach(function (cat) {
      var items = grouped[cat] || [];
      if (!items.length) return;
      var section = document.createElement("section");
      section.className = "sl-category-section";
      section.setAttribute("data-sl-category", cat);
      var h = document.createElement("h3");
      h.className = "sl-category-heading";
      h.textContent = CATEGORY_LABELS[cat] || cat;
      section.appendChild(h);
      var grid = document.createElement("div");
      grid.className = "sl-story-grid";
      items.forEach(function (story) {
        grid.appendChild(buildStoryCard(story));
      });
      section.appendChild(grid);
      root.appendChild(section);
    });
  }

  function buildStoryCard(story) {
    var art = document.createElement("article");
    art.className = "sl-story-card card card-elevated";
    art.setAttribute("data-story-id", story.id);

    var head = document.createElement("div");
    head.className = "sl-story-card-head";
    var tags = document.createElement("div");
    tags.className = "sl-story-tags";
    var catTag = document.createElement("span");
    catTag.className = "tag tag-soft";
    catTag.textContent = CATEGORY_LABELS[story.category] || story.category;
    tags.appendChild(catTag);
    var srcTag = document.createElement("span");
    srcTag.className = "tag tag-ghost";
    srcTag.textContent = SOURCE_LABELS[story.sourceType] || story.sourceType;
    tags.appendChild(srcTag);
    head.appendChild(tags);
    art.appendChild(head);

    var h = document.createElement("h4");
    h.className = "sl-story-card-title";
    h.textContent = story.title || "Untitled";
    art.appendChild(h);

    if (story.summary) {
      var sum = document.createElement("p");
      sum.className = "sl-story-summary text-muted text-small";
      sum.textContent = story.summary;
      art.appendChild(sum);
    }

    if (story.relatedRole) {
      var rel = document.createElement("p");
      rel.className = "sl-story-related text-small";
      rel.innerHTML =
        '<span class="text-muted">Related role:</span> ' + escapeHtml(story.relatedRole);
      art.appendChild(rel);
    }

    if (story.bestUsedFor && story.bestUsedFor.length) {
      var bu = document.createElement("div");
      bu.className = "sl-story-bestfor";
      bu.innerHTML =
        '<span class="sl-story-bestfor-label text-muted text-small">Best used for</span><ul class="sl-story-bestfor-list">' +
        story.bestUsedFor
          .map(function (q) {
            return "<li>" + escapeHtml(q) + "</li>";
          })
          .join("") +
        "</ul>";
      art.appendChild(bu);
    }

    var details = document.createElement("details");
    details.className = "sl-story-details";
    var summ = document.createElement("summary");
    summ.className = "sl-story-details-summary";
    summ.textContent = "Full story & STAR breakdown";
    details.appendChild(summ);
    var body = document.createElement("div");
    body.className = "sl-story-details-body";
    function addBlock(label, text) {
      if (!text || !String(text).trim()) return;
      var d = document.createElement("div");
      d.className = "sl-star-block";
      d.innerHTML =
        '<span class="sl-star-label text-muted text-small">' +
        escapeHtml(label) +
        "</span>" +
        '<p class="sl-star-text mb-0">' +
        escapeHtml(text).replace(/\n/g, "<br/>") +
        "</p>";
      body.appendChild(d);
    }
    addBlock("Situation", story.situation);
    addBlock("Task", story.task);
    addBlock("Action", story.action);
    addBlock("Result", story.result);
    addBlock("Takeaway", story.takeaway);
    var full = document.createElement("div");
    full.className = "sl-story-full";
    full.innerHTML =
      '<span class="sl-star-label text-muted text-small">Full narrative</span>' +
      '<div class="sl-story-full-prose prose prose-panel text-small">' +
      escapeHtml(story.content || "—").replace(/\n/g, "<br/>") +
      "</div>";
    body.appendChild(full);
    details.appendChild(body);
    art.appendChild(details);

    var actions = document.createElement("div");
    actions.className = "sl-story-actions row-actions";
    actions.innerHTML =
      '<button type="button" class="btn btn-secondary btn-sm" data-sl-act="edit" data-sl-id="' +
      escapeHtml(story.id) +
      '">Edit</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-sl-act="improve" data-sl-id="' +
      escapeHtml(story.id) +
      '">Improve with AI</button>' +
      '<a class="btn btn-primary btn-sm" href="/interview?story=' +
      encodeURIComponent(story.id) +
      '">Practice this story</a>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-sl-act="flashcard" data-sl-id="' +
      escapeHtml(story.id) +
      '">Add flashcard</button>' +
      '<button type="button" class="btn btn-danger btn-sm" data-sl-act="delete" data-sl-id="' +
      escapeHtml(story.id) +
      '">Delete</button>';
    art.appendChild(actions);

    return art;
  }

  function openSlModal(which) {
    var bd = $("sl-modal-backdrop");
    var md = $("sl-modal");
    if (bd) {
      bd.hidden = false;
      bd.setAttribute("aria-hidden", "false");
    }
    if (md) {
      md.hidden = false;
      md.setAttribute("aria-hidden", "false");
    }
    $("sl-modal-edit-fields").hidden = which !== "edit";
    $("sl-modal-improve-fields").hidden = which !== "improve";
    $("sl-modal-title").textContent = which === "edit" ? "Edit story" : "Improve with AI";
  }

  function closeSlModal() {
    var bd = $("sl-modal-backdrop");
    var md = $("sl-modal");
    if (bd) {
      bd.hidden = true;
      bd.setAttribute("aria-hidden", "true");
    }
    if (md) {
      md.hidden = true;
      md.setAttribute("aria-hidden", "true");
    }
    editingId = null;
    improvingId = null;
    var err = $("sl-modal-error");
    if (err) {
      err.textContent = "";
      err.hidden = true;
    }
  }

  function fillEditForm(story) {
    $("sl-edit-id").value = story.id;
    $("sl-edit-title").value = story.title || "";
    $("sl-edit-category").value = story.category || "impact";
    $("sl-edit-summary").value = story.summary || "";
    $("sl-edit-content").value = story.content || "";
    $("sl-edit-situation").value = story.situation || "";
    $("sl-edit-task").value = story.task || "";
    $("sl-edit-action").value = story.action || "";
    $("sl-edit-result").value = story.result || "";
    $("sl-edit-takeaway").value = story.takeaway || "";
    $("sl-edit-bestfor").value = (story.bestUsedFor || []).join("\n");
    $("sl-edit-sourcetype").value = story.sourceType || "resume";
    $("sl-edit-relatedrole").value = story.relatedRole || "";
    $("sl-edit-relatedjob").value = story.relatedJobId || "";
  }

  function parseBestForTextarea() {
    var raw = ($("sl-edit-bestfor") && $("sl-edit-bestfor").value) || "";
    return raw
      .split(/\r?\n/)
      .map(function (l) {
        return l.trim();
      })
      .filter(Boolean);
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target.closest("[data-sl-act]");
    if (!t || !t.getAttribute("data-sl-act")) return;
    var act = t.getAttribute("data-sl-act");
    var id = t.getAttribute("data-sl-id");
    var story = storiesCache.find(function (s) {
      return s.id === id;
    });
    if (act === "edit" && story) {
      editingId = story.id;
      fillEditForm(story);
      openSlModal("edit");
    }
    if (act === "improve" && story) {
      improvingId = story.id;
      $("sl-improve-instruction").value = "";
      openSlModal("improve");
    }
    if (act === "delete" && id) {
      if (!confirm("Delete this story from your library?")) return;
      fetch("/api/stories/" + encodeURIComponent(id), { method: "DELETE", credentials: "same-origin" }).then(function (r) {
        if (!r.ok) return r.json().then(function (d) {
          alert((d && d.error) || "Delete failed");
        });
        loadStories();
      });
    }

    if (act === "flashcard" && id) {
      (async function () {
        showStoryBanner("Creating flashcard…", false);
        try {
          var r = await fetch("/api/flashcards", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ generateFrom: "story", storyId: id }),
          });
          var data = {};
          try {
            data = await r.json();
          } catch (_) {}
          if (!r.ok) {
            showStoryBanner((data && data.details) || data.error || "Could not create flashcard.", true);
            return;
          }
          showStoryBanner("Flashcard added — open the Flashcards tab to review.", false);
          document.dispatchEvent(new CustomEvent("flashcards:refresh"));
        } catch (e) {
          showStoryBanner("Network error.", true);
        }
      })();
    }
  });

  $("sl-modal-backdrop") &&
    $("sl-modal-backdrop").addEventListener("click", function () {
      closeSlModal();
    });
  $("sl-modal-close") &&
    $("sl-modal-close").addEventListener("click", function () {
      closeSlModal();
    });
  $("sl-modal-cancel") &&
    $("sl-modal-cancel").addEventListener("click", function () {
      closeSlModal();
    });
  $("sl-modal-cancel-2") &&
    $("sl-modal-cancel-2").addEventListener("click", function () {
      closeSlModal();
    });

  $("sl-modal-save") &&
    $("sl-modal-save").addEventListener("click", async function () {
      var id = $("sl-edit-id") && $("sl-edit-id").value;
      if (!id) return;
      var errEl = $("sl-modal-error");
      if (errEl) {
        errEl.hidden = true;
        errEl.textContent = "";
      }
      var body = {
        title: ($("sl-edit-title") && $("sl-edit-title").value) || "",
        category: ($("sl-edit-category") && $("sl-edit-category").value) || "impact",
        summary: ($("sl-edit-summary") && $("sl-edit-summary").value) || "",
        content: ($("sl-edit-content") && $("sl-edit-content").value) || "",
        situation: ($("sl-edit-situation") && $("sl-edit-situation").value) || "",
        task: ($("sl-edit-task") && $("sl-edit-task").value) || "",
        action: ($("sl-edit-action") && $("sl-edit-action").value) || "",
        result: ($("sl-edit-result") && $("sl-edit-result").value) || "",
        takeaway: ($("sl-edit-takeaway") && $("sl-edit-takeaway").value) || "",
        bestUsedFor: parseBestForTextarea(),
        sourceType: ($("sl-edit-sourcetype") && $("sl-edit-sourcetype").value) || "resume",
        relatedRole: ($("sl-edit-relatedrole") && $("sl-edit-relatedrole").value) || "",
      };
      var j = ($("sl-edit-relatedjob") && $("sl-edit-relatedjob").value.trim()) || "";
      body.relatedJobId = j || null;
      try {
        var r = await fetch("/api/stories/" + encodeURIComponent(id), {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        var data = {};
        try {
          data = await r.json();
        } catch (_) {}
        if (!r.ok) {
          if (errEl) {
            errEl.textContent = (data && data.details) || data.error || "Save failed";
            errEl.hidden = false;
          }
          return;
        }
        closeSlModal();
        loadStories();
      } catch (e) {
        if (errEl) {
          errEl.textContent = "Network error.";
          errEl.hidden = false;
        }
      }
    });

  function presetInstruction(text) {
    var ta = $("sl-improve-instruction");
    if (ta) ta.value = text;
  }

  document.querySelectorAll("[data-sl-preset]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      presetInstruction(btn.getAttribute("data-sl-preset") || "");
    });
  });

  $("sl-modal-improve-run") &&
    $("sl-modal-improve-run").addEventListener("click", async function () {
      if (!improvingId) return;
      var instr = ($("sl-improve-instruction") && $("sl-improve-instruction").value.trim()) || "";
      var errEl = $("sl-modal-error");
      if (!instr) {
        if (errEl) {
          errEl.textContent = "Add an instruction or pick a preset.";
          errEl.hidden = false;
        }
        return;
      }
      if (errEl) {
        errEl.hidden = true;
        errEl.textContent = "";
      }
      var btn = $("sl-modal-improve-run");
      if (btn) {
        btn.disabled = true;
        btn.textContent = "Working…";
      }
      try {
        var r = await fetch("/api/stories/" + encodeURIComponent(improvingId) + "/improve", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ instruction: instr }),
        });
        var data = {};
        try {
          data = await r.json();
        } catch (_) {}
        if (!r.ok) {
          if (errEl) {
            errEl.textContent = (data && data.details) || data.error || "Improve failed";
            errEl.hidden = false;
          }
          return;
        }
        closeSlModal();
        loadStories();
      } catch (e) {
        if (errEl) {
          errEl.textContent = "Network error.";
          errEl.hidden = false;
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "Apply improvement";
        }
      }
    });

  $("story-library-refresh") &&
    $("story-library-refresh").addEventListener("click", function () {
      loadStories();
    });

  if ($("story-library-root")) {
    loadStories();
  }
})();
