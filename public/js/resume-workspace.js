/**
 * Resume workspace — structured editing + tailoring analysis panel.
 * Persists plain text via PUT /api/resume/draft; tailoring via POST /api/resume/suggest (resumeText + jobId → JD from DB, Gemini, hybrid scores);
 * structured parse via POST /api/resume/parse-structure (Gemini).
 * Field-level AI rewrite: modal UI only (submit shows placeholder until backend exists).
 */
(function () {
  "use strict";

  function uid(prefix) {
    return (prefix || "id") + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }

  function defaultState() {
    return {
      sourceText: "",
      contact: { firstName: "", lastName: "", email: "", phone: "" },
      education: [],
      skills: [],
      projects: [],
      experience: [],
    };
  }

  function getByPath(obj, path) {
    var parts = path.split(".");
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null) return undefined;
      var p = parts[i];
      if (/^\d+$/.test(p)) cur = cur[parseInt(p, 10)];
      else cur = cur[p];
    }
    return cur;
  }

  function setByPath(obj, path, value) {
    var parts = path.split(".");
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      var p = parts[i];
      var next = parts[i + 1];
      if (/^\d+$/.test(p)) {
        p = parseInt(p, 10);
        if (!cur[p]) cur[p] = /^\d+$/.test(next) ? [] : {};
        cur = cur[p];
      } else {
        if (!cur[p]) cur[p] = /^\d+$/.test(next) ? [] : {};
        cur = cur[p];
      }
    }
    var last = parts[parts.length - 1];
    if (/^\d+$/.test(last)) cur[parseInt(last, 10)] = value;
    else cur[last] = value;
  }

  /** Best-effort parse of pasted resume text into structured workspace (no server). */
  function hydrateFromPlainText(text) {
    var state = defaultState();
    state.sourceText = String(text || "").trim();
    var t = state.sourceText;
    if (!t) return state;

    var emailM = t.match(/[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}/);
    if (emailM) state.contact.email = emailM[0];

    var phoneM = t.match(/\+?\d[\d\s().-]{8,}\d/);
    if (phoneM) state.contact.phone = phoneM[0].trim();

    var lines = t.split(/\r?\n/).map(function (l) {
      return l.replace(/\s+$/g, "");
    });
    var i = 0;
    while (i < lines.length && !lines[i].trim()) i++;
    if (i < lines.length) {
      var L = lines[i].trim();
      if (L && !/@/.test(L) && !/^\+?\d[\d\s().-]{8,}/.test(L) && !/^#+\s*(education|skills|projects|experience)/i.test(L)) {
        var bits = L.split(/\s+/).filter(Boolean);
        if (bits.length >= 2) {
          state.contact.firstName = bits[0];
          state.contact.lastName = bits.slice(1).join(" ");
        } else state.contact.firstName = L;
        i++;
      }
    }

    function sliceAfterHeader(name) {
      var re = new RegExp(
        "(?:^|\\n)\\s*#*\\s*(?:" + name + ")\\s*:?\\s*\\n([\\s\\S]*?)(?=\\n\\s*#*\\s*(?:education|skills|projects|experience|work\\s+history|employment)\\b|$)",
        "i"
      );
      var m = t.match(re);
      return m ? m[1].trim() : "";
    }

    var edu = sliceAfterHeader("education");
    if (edu) {
      edu.split(/\n\n+/).forEach(function (blk) {
        var ln = blk.split(/\n/).map(function (x) {
          return x.trim();
        }).filter(Boolean);
        if (!ln.length) return;
        state.education.push({
          id: uid("ed"),
          school: ln[0] || "",
          degree: ln[1] || "",
          dates: ln[2] || "",
          notes: ln.slice(3).join("\n"),
        });
      });
    }

    var sk = sliceAfterHeader("skills");
    if (!sk) {
      var skLine = t.match(/^\s*skills?\s*:\s*(.+)$/im);
      if (skLine) sk = skLine[1].trim();
    }
    if (sk) {
      sk.split(/[,•|]\s*|\n/)
        .map(function (s) {
          return s.trim();
        })
        .filter(Boolean)
        .forEach(function (line) {
          state.skills.push({ id: uid("sk"), text: line });
        });
    }

    var pr = sliceAfterHeader("projects");
    if (pr) {
      pr.split(/\n\n+/).forEach(function (blk) {
        var ln = blk.split(/\n/).map(function (x) {
          return x.trim();
        }).filter(Boolean);
        if (!ln.length) return;
        var bullets = [];
        var rest = [];
        ln.slice(1).forEach(function (line) {
          if (/^[-•*]\s?/.test(line)) bullets.push(line.replace(/^[-•*]\s?/, "").trim());
          else rest.push(line);
        });
        state.projects.push({
          id: uid("pr"),
          name: ln[0] || "",
          summary: rest.join(" "),
          bullets: bullets,
        });
      });
    }

    var ex = sliceAfterHeader("experience") || sliceAfterHeader("work\\s+history") || sliceAfterHeader("employment");
    if (ex) {
      ex.split(/\n\n+/).forEach(function (blk) {
        var ln = blk.split(/\n/).map(function (x) {
          return x.trim();
        }).filter(Boolean);
        if (!ln.length) return;
        var company = ln[0];
        var role = "";
        var dates = "";
        var bullets = [];
        if (ln.length >= 2) {
          role = ln[1];
          var mdate = ln[1].match(/\(([^)]+)\)\s*$/);
          if (mdate) {
            dates = mdate[1];
            role = ln[1].replace(/\s*\([^)]+\)\s*$/, "").trim();
          }
        }
        if (ln.length >= 3 && !dates) dates = ln[2];
        var startIdx = dates && ln.length >= 3 ? 3 : 2;
        for (var j = startIdx; j < ln.length; j++) {
          var line = ln[j];
          if (/^[-•*]\s?/.test(line)) bullets.push(line.replace(/^[-•*]\s?/, "").trim());
          else bullets.push(line);
        }
        state.experience.push({
          id: uid("ex"),
          company: company,
          role: role || "",
          dates: dates || "",
          bullets: bullets.length ? bullets : [""],
        });
      });
    }

    var blobFallback = restBodyForExp(t, i, lines);
    if (!state.experience.length && blobFallback) {
      blobFallback.split(/\n\n+/).forEach(function (blk) {
        var ln = blk.split(/\n/).map(function (x) {
          return x.trim();
        }).filter(Boolean);
        if (ln.length < 2) return;
        var bullets = [];
        for (var k = 2; k < ln.length; k++) {
          var z = ln[k];
          bullets.push(/^[-•*]\s?/.test(z) ? z.replace(/^[-•*]\s?/, "").trim() : z);
        }
        state.experience.push({
          id: uid("ex"),
          company: ln[0],
          role: ln[1],
          dates: "",
          bullets: bullets.length ? bullets : [""],
        });
      });
    }

    return state;
  }

  function restBodyForExp(fullText, startLineIdx, linesArr) {
    var joined = linesArr.slice(startLineIdx).join("\n").trim();
    if (!joined) return "";
    if (/experience|work history|employment/i.test(fullText)) return "";
    return joined;
  }

  /** Map POST /api/resume/parse-structure JSON into workspace state (assigns fresh ids). */
  function serverPayloadToState(payload, rawText) {
    var s = defaultState();
    s.sourceText = String(rawText || "").trim();
    var c = payload && payload.contact ? payload.contact : {};
    s.contact.firstName = String(c.firstName || "").trim();
    s.contact.lastName = String(c.lastName || "").trim();
    s.contact.email = String(c.email || "").trim();
    s.contact.phone = String(c.phone || "").trim();

    (payload.education || []).forEach(function (e) {
      s.education.push({
        id: uid("ed"),
        school: String(e.school || "").trim(),
        degree: String(e.degree || "").trim(),
        dates: String(e.dates || "").trim(),
        notes: String(e.notes || "").trim(),
      });
    });
    (payload.skills || []).forEach(function (txt) {
      var t = String(txt || "").trim();
      if (t) s.skills.push({ id: uid("sk"), text: t });
    });
    (payload.projects || []).forEach(function (p) {
      var bullets = Array.isArray(p.bullets) ? p.bullets.map(String).map(function (x) { return x.trim(); }).filter(Boolean) : [];
      s.projects.push({
        id: uid("pr"),
        name: String(p.name || "").trim(),
        summary: String(p.summary || "").trim(),
        bullets: bullets.length ? bullets : [""],
      });
    });
    (payload.experience || []).forEach(function (x) {
      var bullets = Array.isArray(x.bullets)
        ? x.bullets.map(String).map(function (b) { return b.trim(); }).filter(Boolean)
        : [];
      s.experience.push({
        id: uid("ex"),
        company: String(x.company || "").trim(),
        role: String(x.role || "").trim(),
        dates: String(x.dates || "").trim(),
        bullets: bullets.length ? bullets : [""],
      });
    });
    return s;
  }

  /** Fill missing contact fields from the raw resume text (regex + first-line name heuristic). */
  function enrichContactFromRawText(st, raw) {
    var t = String(raw || "").trim();
    if (!t) return;
    var emailM = t.match(/[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}/);
    if (emailM && !st.contact.email) st.contact.email = emailM[0];
    var phoneM = t.match(/\+?\d[\d\s().-]{8,}\d/);
    if (phoneM && !st.contact.phone) st.contact.phone = phoneM[0].trim();
    if (!st.contact.firstName && !st.contact.lastName) {
      var lines = t.split(/\r?\n/).map(function (l) {
        return l.replace(/\s+$/g, "");
      });
      var i = 0;
      while (i < lines.length && !lines[i].trim()) i++;
      if (i < lines.length) {
        var L = lines[i].trim();
        if (
          L &&
          !/@/.test(L) &&
          !/^\+?\d[\d\s().-]{8,}/.test(L) &&
          !/^#+\s*(education|skills|projects|experience)/i.test(L)
        ) {
          var bits = L.split(/\s+/).filter(Boolean);
          if (bits.length >= 2) {
            st.contact.firstName = bits[0];
            st.contact.lastName = bits.slice(1).join(" ");
          } else st.contact.firstName = L;
        }
      }
    }
  }

  function serializeToPlainText(s) {
    var lines = [];
    lines.push([s.contact.firstName, s.contact.lastName].filter(Boolean).join(" ").trim());
    if (s.contact.email) lines.push(s.contact.email);
    if (s.contact.phone) lines.push(s.contact.phone);
    lines.push("");
    lines.push("## Education");
    if (!s.education.length) lines.push("");
    s.education.forEach(function (e) {
      lines.push([e.school, e.degree, e.dates].filter(Boolean).join(" · "));
      if (e.notes) lines.push(e.notes);
      lines.push("");
    });
    lines.push("## Skills");
    lines.push(s.skills.map(function (x) {
      return x.text;
    }).filter(Boolean).join(", "));
    lines.push("");
    lines.push("## Projects");
    s.projects.forEach(function (p) {
      lines.push(p.name || "Project");
      if (p.summary) lines.push(p.summary);
      (p.bullets || []).forEach(function (b) {
        if (b) lines.push("- " + b);
      });
      lines.push("");
    });
    lines.push("## Experience");
    s.experience.forEach(function (x) {
      lines.push(x.company || "");
      var second = [x.role, x.dates ? "(" + x.dates + ")" : ""].filter(Boolean).join(" ").trim();
      if (second) lines.push(second);
      (x.bullets || []).forEach(function (b) {
        if (b) lines.push("- " + b);
      });
      lines.push("");
    });
    return lines.join("\n").trim();
  }

  function syncSourceFromState() {
    var el = document.getElementById("rw-source-text");
    if (!el) return;
    el.value = serializeToPlainText(state);
    state.sourceText = el.value.trim();
  }

  function syncStateFromSource() {
    var el = document.getElementById("rw-source-text");
    if (!el) return;
    state.sourceText = el.value.trim();
  }

  /**
   * Plain text for /api/resume/suggest and full-resume ai-rewrite.
   * Do not call syncSourceFromState() before this: it overwrites the plain-text area with serialized
   * cards and would erase a long paste that was never parsed into the workspace.
   */
  function getResumeTextForTailoring() {
    var ta = document.getElementById("rw-source-text");
    var tv = ta ? String(ta.value || "").trim() : "";
    var sv = serializeToPlainText(state).trim();
    if (ta && sv.length > tv.length) {
      ta.value = sv;
      tv = sv;
    }
    return tv.length >= sv.length ? tv : sv;
  }

  /** Scroll a workspace node into view after layout (new cards, bullets, etc.). */
  function scrollResumeIntoView(el) {
    if (!el) return;
    requestAnimationFrame(function () {
      el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    });
  }

  function scrollResumeSection(section) {
    scrollResumeIntoView(document.querySelector('.rw-main .rw-card[data-section="' + section + '"]'));
  }

  var state = defaultState();
  var editingPath = null;
  /** scope: "field" | "bullets" | "resume"; mode for resume: "clarity" | "tailor" */
  var aiModal = { path: "", label: "", scope: "field", mode: "clarity" };
  /** Snapshot of last tailoring `revisedBullets` + target job for “Save as story” on tailored bullets. */
  var lastAnalysisForStory = { revisedBullets: [], jobId: "", jobLabel: "" };
  /** Latest analysis data for job-aware polish context + validation baseline. */
  var lastTailorAnalysis = null;

  var boot = typeof window.__RESUME_BOOT__ === "object" && window.__RESUME_BOOT__ ? window.__RESUME_BOOT__ : {};
  if (boot.savedResumeText) {
    state = hydrateFromPlainText(boot.savedResumeText);
    var st = document.getElementById("rw-source-text");
    if (st) st.value = boot.savedResumeText;
  }

  function contactInitials() {
    var f = ((state.contact && state.contact.firstName) || "").trim().charAt(0);
    var l = ((state.contact && state.contact.lastName) || "").trim().charAt(0);
    var s = (f + l).toUpperCase();
    return s || "?";
  }

  function contactDisplayName() {
    var n = [state.contact && state.contact.firstName, state.contact && state.contact.lastName]
      .filter(Boolean)
      .join(" ")
      .trim();
    return n || "Your name";
  }

  function fieldRow(label, path, multiline) {
    var val = getByPath(state, path) || "";
    var isEd = editingPath === path;

    var shell = document.createElement("div");
    shell.className = "rw-field-shell";
    shell.dataset.path = path;

    var top = document.createElement("div");
    top.className = "rw-field-top";

    var lab = document.createElement("span");
    lab.className = "rw-field-label";
    lab.textContent = label;

    var actions = document.createElement("div");
    actions.className = "rw-field-actions";
    var btnEdit = document.createElement("button");
    btnEdit.type = "button";
    btnEdit.className = "btn btn-ghost btn-sm rw-field-action-btn";
    btnEdit.textContent = isEd ? "Done" : "Edit";
    btnEdit.dataset.action = isEd ? "save-field" : "edit-field";
    btnEdit.dataset.path = path;
    var btnAi = document.createElement("button");
    btnAi.type = "button";
    btnAi.className = "btn btn-ghost btn-sm rw-ai-btn rw-field-action-btn";
    btnAi.innerHTML = '<span class="rw-ai-icon" aria-hidden="true">✦</span> AI';
    btnAi.dataset.action = "ai-field";
    btnAi.dataset.path = path;
    btnAi.dataset.label = label;
    actions.appendChild(btnEdit);
    actions.appendChild(btnAi);
    top.appendChild(lab);
    top.appendChild(actions);

    var valueBox = document.createElement("div");
    valueBox.className = "rw-field-value" + (isEd ? " is-editing" : "");

    if (isEd) {
      var inp = multiline ? document.createElement("textarea") : document.createElement("input");
      inp.className = multiline ? "input textarea rw-field-input" : "input rw-field-input";
      if (!multiline) inp.type = "text";
      inp.value = val;
      inp.dataset.editInput = "1";
      valueBox.appendChild(inp);
    } else {
      var disp = document.createElement("div");
      disp.className = "rw-field-display";
      disp.textContent = val || "—";
      valueBox.appendChild(disp);
    }

    shell.appendChild(top);
    shell.appendChild(valueBox);
    return shell;
  }

  function renderContact() {
    var root = document.getElementById("rw-contact-fields");
    if (!root) return;
    root.innerHTML = "";

    var hero = document.createElement("div");
    hero.className = "rw-profile-hero";
    var av = document.createElement("div");
    av.className = "rw-profile-avatar";
    av.setAttribute("aria-hidden", "true");
    av.textContent = contactInitials();
    var hb = document.createElement("div");
    hb.className = "rw-profile-hero-text";
    var hname = document.createElement("p");
    hname.className = "rw-profile-name";
    hname.textContent = contactDisplayName();
    var hsub = document.createElement("p");
    hsub.className = "rw-profile-sub";
    hsub.textContent = (state.contact && state.contact.email) || "Add email in the fields below";
    hb.appendChild(hname);
    hb.appendChild(hsub);
    hero.appendChild(av);
    hero.appendChild(hb);
    root.appendChild(hero);

    var grid = document.createElement("div");
    grid.className = "rw-contact-grid";
    grid.appendChild(fieldRow("First name", "contact.firstName", false));
    grid.appendChild(fieldRow("Last name", "contact.lastName", false));
    grid.appendChild(fieldRow("Email", "contact.email", false));
    grid.appendChild(fieldRow("Phone", "contact.phone", false));
    root.appendChild(grid);
  }

  function renderEducation() {
    var root = document.getElementById("rw-education-list");
    if (!root) return;
    root.innerHTML = "";
    state.education.forEach(function (e, idx) {
      var card = document.createElement("div");
      card.className = "rw-subcard";
      card.setAttribute("data-rw-edu-index", String(idx));
      var head = document.createElement("div");
      head.className = "rw-subcard-head";
      var title = document.createElement("span");
      title.className = "rw-subcard-title";
      title.textContent = e.school || "Education entry";
      var rm = document.createElement("button");
      rm.type = "button";
      rm.className = "btn btn-ghost btn-sm text-danger";
      rm.textContent = "Remove";
      rm.dataset.action = "remove-education";
      rm.dataset.index = String(idx);
      head.appendChild(title);
      head.appendChild(rm);
      card.appendChild(head);
      var fields = document.createElement("div");
      fields.className = "rw-edu-fields";
      ["school", "degree", "dates", "notes"].forEach(function (key) {
        var path = "education." + idx + "." + key;
        var lab = key.charAt(0).toUpperCase() + key.slice(1);
        fields.appendChild(fieldRow(lab, path, key === "notes"));
      });
      card.appendChild(fields);
      root.appendChild(card);
    });
    if (!state.education.length) {
      var empty = document.createElement("div");
      empty.className = "rw-empty-state";
      empty.innerHTML =
        "<p class=\"rw-empty-title\">No education blocks yet</p><p class=\"rw-empty-text\">Parse from your source text or tap <strong>Add school</strong> to start a clean entry.</p>";
      root.appendChild(empty);
    }
  }

  function renderSkills() {
    var root = document.getElementById("rw-skills-list");
    if (!root) return;
    root.innerHTML = "";
    var row = document.createElement("div");
    row.className = "rw-skills-row";
    state.skills.forEach(function (sk, idx) {
      var path = "skills." + idx + ".text";
      var isEd = editingPath === path;
      var chip = document.createElement("div");
      chip.className = "rw-skill-chip" + (isEd ? " is-editing" : "");
      chip.setAttribute("data-rw-skill-index", String(idx));
      if (isEd) {
        var inp = document.createElement("input");
        inp.type = "text";
        inp.className = "input rw-skill-input";
        inp.value = sk.text || "";
        inp.dataset.editInput = "1";
        chip.appendChild(inp);
      } else {
        var sp = document.createElement("span");
        sp.className = "rw-skill-text" + (!sk.text ? " is-placeholder" : "");
        sp.textContent = sk.text || "New skill";
        chip.appendChild(sp);
      }
      var act = document.createElement("div");
      act.className = "rw-skill-act";
      var b1 = document.createElement("button");
      b1.type = "button";
      b1.className = "btn btn-ghost btn-sm";
      b1.textContent = isEd ? "Done" : "Edit";
      b1.dataset.action = isEd ? "save-field" : "edit-field";
      b1.dataset.path = path;
      var b2 = document.createElement("button");
      b2.type = "button";
      b2.className = "btn btn-ghost btn-sm rw-ai-btn";
      b2.innerHTML = "✦";
      b2.title = "AI improve";
      b2.dataset.action = "ai-field";
      b2.dataset.path = path;
      b2.dataset.label = "Skill";
      var b3 = document.createElement("button");
      b3.type = "button";
      b3.className = "btn btn-ghost btn-sm";
      b3.textContent = "×";
      b3.dataset.action = "remove-skill";
      b3.dataset.index = String(idx);
      act.appendChild(b1);
      act.appendChild(b2);
      act.appendChild(b3);
      chip.appendChild(act);
      row.appendChild(chip);
    });
    if (state.skills.length) root.appendChild(row);
    if (!state.skills.length) {
      var empty = document.createElement("div");
      empty.className = "rw-empty-state rw-empty-state--inline";
      empty.innerHTML =
        "<p class=\"rw-empty-title\">No skills yet</p><p class=\"rw-empty-text\">Add chips for tools, domains, and strengths recruiters search for.</p>";
      root.appendChild(empty);
    }
  }

  function renderProjects() {
    var root = document.getElementById("rw-projects-list");
    if (!root) return;
    root.innerHTML = "";
    state.projects.forEach(function (p, idx) {
      var card = document.createElement("div");
      card.className = "rw-subcard";
      card.setAttribute("data-rw-project-index", String(idx));
      var head = document.createElement("div");
      head.className = "rw-subcard-head";
      var ttl = document.createElement("span");
      ttl.className = "rw-subcard-title";
      ttl.textContent = p.name || "Project";
      head.appendChild(ttl);
      var rm = document.createElement("button");
      rm.type = "button";
      rm.className = "btn btn-ghost btn-sm text-danger";
      rm.textContent = "Remove";
      rm.dataset.action = "remove-project";
      rm.dataset.index = String(idx);
      head.appendChild(rm);
      card.appendChild(head);
      ["name", "summary"].forEach(function (key) {
        card.appendChild(fieldRow(key === "name" ? "Name" : "Summary", "projects." + idx + "." + key, key === "summary"));
      });
      card.appendChild(
        bulletsUnifiedBlock("projects." + idx + ".bullets", "Bullets", p.name || "Project", "add-project-bullet")
      );
      var prStoryRow = document.createElement("div");
      prStoryRow.className = "rw-save-story-row";
      var prStoryBtn = document.createElement("button");
      prStoryBtn.type = "button";
      prStoryBtn.className = "btn btn-secondary btn-sm";
      prStoryBtn.textContent = "Save to Story Library";
      prStoryBtn.dataset.action = "save-story-project";
      prStoryBtn.dataset.index = String(idx);
      prStoryRow.appendChild(prStoryBtn);
      card.appendChild(prStoryRow);
      root.appendChild(card);
    });
    if (!state.projects.length) {
      var empty = document.createElement("div");
      empty.className = "rw-empty-state";
      empty.innerHTML =
        "<p class=\"rw-empty-title\">No projects yet</p><p class=\"rw-empty-text\">Highlight notable work outside your day job—parse from text or add a project card.</p>";
      root.appendChild(empty);
    }
  }

  /** One boxed block for all bullets in an experience or project card (one line per bullet when editing). */
  function bulletsUnifiedBlock(basePath, label, ctx, addBulletAction) {
    var arr = getByPath(state, basePath);
    if (!Array.isArray(arr)) arr = [""];
    var isEd = editingPath === basePath;
    var box = document.createElement("div");
    box.className = "rw-bullets-unified";
    box.setAttribute("data-path", basePath);

    var head = document.createElement("div");
    head.className = "rw-bullets-unified-head";
    var lab = document.createElement("span");
    lab.className = "rw-bullets-label";
    lab.textContent = label;
    head.appendChild(lab);
    var tact = document.createElement("div");
    tact.className = "rw-bullets-unified-act";
    var e = document.createElement("button");
    e.type = "button";
    e.className = "btn btn-ghost btn-sm";
    e.textContent = isEd ? "Done" : "Edit";
    e.dataset.action = isEd ? "save-field" : "edit-field";
    e.dataset.path = basePath;
    var a = document.createElement("button");
    a.type = "button";
    a.className = "btn btn-ghost btn-sm rw-ai-btn";
    a.innerHTML = '<span class="rw-ai-icon" aria-hidden="true">✦</span> AI';
    a.dataset.action = "ai-field";
    a.dataset.path = basePath;
    a.dataset.label = (ctx ? ctx + " — " : "") + label;
    tact.appendChild(e);
    tact.appendChild(a);
    head.appendChild(tact);
    box.appendChild(head);

    var body = document.createElement("div");
    body.className = "rw-bullets-unified-body";
    if (isEd) {
      var ta = document.createElement("textarea");
      ta.className = "input textarea rw-bullets-textarea";
      ta.rows = Math.min(14, Math.max(4, arr.length + 2));
      ta.value = arr.join("\n");
      ta.dataset.editInput = "1";
      body.appendChild(ta);
      var hint = document.createElement("p");
      hint.className = "text-muted text-small rw-bullets-hint mb-0";
      hint.textContent = "One line per bullet. Blank lines are ignored.";
      body.appendChild(hint);
    } else {
      var prose = document.createElement("div");
      prose.className = "rw-bullets-prose";
      var nonEmpty = arr
        .map(function (l) {
          return String(l || "").trim();
        })
        .filter(Boolean);
      if (!nonEmpty.length) {
        prose.className += " is-placeholder";
        prose.textContent = "Add accomplishments (tap Edit to write one line per bullet).";
      } else {
        nonEmpty.forEach(function (line) {
          var p = document.createElement("p");
          p.className = "rw-bullets-prose-line";
          p.textContent = line;
          prose.appendChild(p);
        });
      }
      body.appendChild(prose);
    }
    box.appendChild(body);

    var idxMatch = basePath.match(/\.(\d+)\.bullets$/);
    var idx = idxMatch ? idxMatch[1] : "0";
    var addB = document.createElement("button");
    addB.type = "button";
    addB.className = "btn btn-ghost btn-sm rw-exp-add-bullet";
    addB.textContent = "+ Add bullet";
    addB.dataset.action = addBulletAction || "add-exp-bullet";
    addB.dataset.index = idx;
    box.appendChild(addB);

    return box;
  }

  function renderExperience() {
    var root = document.getElementById("rw-experience-list");
    if (!root) return;
    root.innerHTML = "";
    state.experience.forEach(function (x, idx) {
      var card = document.createElement("article");
      card.className = "rw-exp-card";
      card.setAttribute("data-rw-exp-index", String(idx));
      var head = document.createElement("div");
      head.className = "rw-exp-card-head";
      var left = document.createElement("div");
      left.className = "rw-exp-card-titles";
      var h4 = document.createElement("h4");
      h4.className = "rw-exp-company";
      h4.textContent = x.company || "Company";
      var sub = document.createElement("p");
      sub.className = "rw-exp-role-dates";
      sub.textContent = [x.role, x.dates].filter(Boolean).join(" · ") || "Role · dates";
      left.appendChild(h4);
      left.appendChild(sub);
      var rm = document.createElement("button");
      rm.type = "button";
      rm.className = "btn btn-ghost btn-sm text-danger";
      rm.textContent = "Remove role";
      rm.dataset.action = "remove-experience";
      rm.dataset.index = String(idx);
      head.appendChild(left);
      head.appendChild(rm);
      card.appendChild(head);
      var body = document.createElement("div");
      body.className = "rw-exp-body";
      ["company", "role", "dates"].forEach(function (key) {
        var lab = key === "company" ? "Company" : key === "role" ? "Role" : "Dates";
        body.appendChild(fieldRow(lab, "experience." + idx + "." + key, false));
      });
      body.appendChild(
        bulletsUnifiedBlock("experience." + idx + ".bullets", "Description", x.company || x.role, "add-exp-bullet")
      );
      var expStoryRow = document.createElement("div");
      expStoryRow.className = "rw-save-story-row";
      var expStoryBtn = document.createElement("button");
      expStoryBtn.type = "button";
      expStoryBtn.className = "btn btn-secondary btn-sm";
      expStoryBtn.textContent = "Save to Story Library";
      expStoryBtn.dataset.action = "save-story-experience";
      expStoryBtn.dataset.index = String(idx);
      expStoryRow.appendChild(expStoryBtn);
      body.appendChild(expStoryRow);
      card.appendChild(body);
      root.appendChild(card);
    });
    if (!state.experience.length) {
      var empty = document.createElement("div");
      empty.className = "rw-empty-state";
      empty.innerHTML =
        "<p class=\"rw-empty-title\">No roles yet</p><p class=\"rw-empty-text\">Each job becomes its own card with timeline and bullets—parse from text or add a role.</p>";
      root.appendChild(empty);
    }
  }

  function render() {
    renderContact();
    renderEducation();
    renderSkills();
    renderProjects();
    renderExperience();
  }

  function showError(msg) {
    var el = document.getElementById("rw-page-error");
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
  }

  function setLoading(on) {
    var el = document.getElementById("rw-loading");
    if (el) el.hidden = !on;
  }

  var saveStatusTimer = null;
  function setSaveStatus(msg, isErr, clearAfterMs) {
    var el = document.getElementById("rw-save-status");
    if (!el) return;
    if (saveStatusTimer) {
      clearTimeout(saveStatusTimer);
      saveStatusTimer = null;
    }
    el.textContent = msg || "";
    el.classList.toggle("text-danger", !!isErr);
    if (msg && clearAfterMs > 0) {
      saveStatusTimer = setTimeout(function () {
        el.textContent = "";
        el.classList.remove("text-danger");
        saveStatusTimer = null;
      }, clearAfterMs);
    }
  }

  function openModal(opts) {
    if (typeof opts === "string") {
      opts = { path: opts, label: arguments[1] || "", scope: "field" };
    }
    aiModal.path = opts.path || "";
    aiModal.label = opts.label || opts.path || "";
    aiModal.scope = opts.scope || "field";
    aiModal.mode = opts.mode === "tailor" ? "tailor" : "clarity";
    var bd = document.getElementById("rw-modal-backdrop");
    var md = document.getElementById("rw-modal");
    var ctx = document.getElementById("rw-modal-context");
    var rq = document.getElementById("rw-modal-request");
    var title = document.getElementById("rw-modal-title");
    var note = document.getElementById("rw-modal-note");
    if (ctx) {
      if (aiModal.scope === "resume") {
        if (aiModal.mode === "tailor") {
          ctx.textContent =
            "Tailors the full resume for the selected job. We preserve factual metrics and run before/after guardrails before applying.";
        } else {
          ctx.textContent =
            "Improves clarity across the full resume. We preserve factual metrics and run before/after guardrails before applying.";
        }
      } else if (aiModal.scope === "bullets") {
        ctx.textContent = "Applies only to this accomplishment block: " + (aiModal.label || aiModal.path);
      } else {
        ctx.textContent = aiModal.label || aiModal.path;
      }
    }
    if (rq) rq.value = "";
    if (title) {
      if (aiModal.scope === "resume") title.textContent = aiModal.mode === "tailor" ? "Tailor for This Job" : "Improve Clarity";
      else title.textContent = "Improve with AI";
    }
    if (note) {
      if (aiModal.scope === "resume") {
        note.textContent =
          aiModal.mode === "tailor"
            ? "Uses selected JD + latest analysis context (matched skills, missing emphasis). If rewrite weakens key dimensions, it will be withheld."
            : "Focuses on stronger clarity and phrasing while preserving metrics/ownership. If rewrite weakens key dimensions, it will be withheld.";
      } else if (aiModal.scope === "bullets") {
        note.textContent = "Sends the lines in this box plus your note; returned lines replace the block.";
      } else {
        note.textContent =
          "Sends this field’s current text plus your note; the model returns a single replacement string.";
      }
    }
    if (bd) {
      bd.hidden = false;
      bd.setAttribute("aria-hidden", "false");
    }
    if (md) {
      md.hidden = false;
      md.setAttribute("aria-hidden", "false");
    }
  }

  function closeModal() {
    var bd = document.getElementById("rw-modal-backdrop");
    var md = document.getElementById("rw-modal");
    if (bd) {
      bd.hidden = true;
      bd.setAttribute("aria-hidden", "true");
    }
    if (md) {
      md.hidden = true;
      md.setAttribute("aria-hidden", "true");
    }
    aiModal.path = "";
    aiModal.scope = "field";
    aiModal.mode = "clarity";
  }

  function renderAnalysis(data) {
    var scoreN = document.getElementById("rw-score-number");
    var scoreBar = document.getElementById("rw-score-bar");
    var scoreEx = document.getElementById("rw-score-expl");
    var breakdownEl = document.getElementById("rw-score-breakdown");
    var breakdownList = document.getElementById("rw-score-breakdown-list");
    var sum = document.getElementById("rw-analysis-summary");
    var matchedPh = document.getElementById("rw-matched-placeholder");
    var matchedList = document.getElementById("rw-matched-list");
    var miss = document.getElementById("rw-missing");
    var focusPh = document.getElementById("rw-focus-placeholder");
    var focusList = document.getElementById("rw-focus-list");
    var bullets = document.getElementById("rw-bullet-ideas");
    var meta = document.getElementById("rw-analysis-meta");

    var sc = data.compatibilityScore;
    if (typeof sc === "string") sc = Number(sc);
    if (scoreN) scoreN.textContent = typeof sc === "number" && !isNaN(sc) ? String(Math.round(sc)) : "—";
    if (scoreBar) {
      var pct = typeof sc === "number" && !isNaN(sc) ? Math.max(0, Math.min(100, sc)) : 0;
      scoreBar.style.width = pct + "%";
    }
    if (scoreEx) {
      scoreEx.textContent = "";
      scoreEx.appendChild(document.createTextNode(data.compatibilityExplanation || ""));
    }

    var sb = data.scoreBreakdown;
    if (breakdownEl && breakdownList) {
      if (sb && typeof sb.keywordMatch === "number" && !isNaN(sb.keywordMatch)) {
        breakdownEl.hidden = false;
        breakdownList.innerHTML = "";
        var defs = [
          { key: "keywordMatch", label: "Keyword match" },
          { key: "roleAlignment", label: "Role alignment" },
          { key: "impactEvidence", label: "Impact evidence" },
          { key: "clarityStructure", label: "Clarity / structure" },
        ];
        defs.forEach(function (d) {
          var v = sb[d.key];
          if (typeof v !== "number" || isNaN(v)) return;
          var li = document.createElement("li");
          li.className = "rw-score-sub";
          var lb = document.createElement("span");
          lb.className = "rw-score-sub-label";
          lb.textContent = d.label;
          var nv = document.createElement("span");
          nv.className = "rw-score-sub-val";
          nv.textContent = String(Math.round(v));
          var bw = document.createElement("div");
          bw.className = "rw-score-sub-bar-wrap";
          var bar = document.createElement("div");
          bar.className = "rw-score-sub-bar";
          bar.style.width = Math.max(0, Math.min(100, v)) + "%";
          bw.appendChild(bar);
          li.appendChild(lb);
          li.appendChild(nv);
          li.appendChild(bw);
          breakdownList.appendChild(li);
        });
      } else {
        breakdownEl.hidden = true;
        breakdownList.innerHTML = "";
      }
    }

    if (sum) {
      sum.textContent = "";
      sum.appendChild(document.createTextNode(data.jobSummary || ""));
    }

    var rsBlock = document.getElementById("rw-reasoning-summary-block");
    var rs = document.getElementById("rw-reasoning-summary");
    if (rs && rsBlock) {
      var rtxt = (data.reasoningSummary || "").trim();
      rs.textContent = rtxt;
      rsBlock.hidden = !rtxt;
    }

    var matched = [];
    (data.requirementFit || []).forEach(function (r) {
      if (r.fit === "strong" && r.requirement) matched.push(r.requirement + (r.evidence ? " — " + r.evidence : ""));
    });
    if (matchedList) {
      matchedList.innerHTML = "";
      matched.forEach(function (t) {
        var li = document.createElement("li");
        li.textContent = t;
        matchedList.appendChild(li);
      });
    }
    if (matchedPh) matchedPh.hidden = matched.length > 0;

    var focus = [];
    (data.requirementFit || []).forEach(function (r) {
      if (r.fit !== "strong" && r.requirement) {
        focus.push("[" + (r.fit || "?") + "] " + r.requirement + " — " + (r.evidence || ""));
      }
    });
    if (focusList) {
      focusList.innerHTML = "";
      focus.slice(0, 16).forEach(function (t) {
        var li = document.createElement("li");
        li.textContent = t;
        focusList.appendChild(li);
      });
    }
    if (focusPh) focusPh.hidden = focus.length > 0;

    if (miss) {
      miss.textContent = "";
      miss.appendChild(document.createTextNode(data.missingEmphasis || ""));
    }

    var jobSelStory = document.getElementById("rw-job-select");
    lastAnalysisForStory.revisedBullets = (data.revisedBullets || []).map(function (x) {
      return String(x || "").trim();
    });
    lastAnalysisForStory.jobId = (jobSelStory && jobSelStory.value) || "";
    lastAnalysisForStory.jobLabel =
      jobSelStory && jobSelStory.selectedOptions && jobSelStory.selectedOptions[0]
        ? String(jobSelStory.selectedOptions[0].textContent || "").trim()
        : "";

    if (bullets) {
      bullets.innerHTML = "";
      (data.revisedBullets || []).forEach(function (b, bi) {
        var text = String(b || "").trim();
        if (!text) return;
        var li = document.createElement("li");
        li.className = "rw-bullet-idea-item";
        var inner = document.createElement("div");
        inner.className = "rw-bullet-idea-inner";
        var p = document.createElement("p");
        p.className = "rw-bullet-idea-text mb-0";
        p.textContent = text;
        var sb = document.createElement("button");
        sb.type = "button";
        sb.className = "btn btn-secondary btn-sm";
        sb.textContent = "Save as story";
        sb.dataset.action = "save-story-tailored-bullet";
        sb.dataset.bulletIndex = String(bi);
        inner.appendChild(p);
        inner.appendChild(sb);
        li.appendChild(inner);
        bullets.appendChild(li);
      });
    }

    if (meta) {
      if (data.meta) {
        meta.textContent =
          (data.meta.company || "") +
          " — " +
          (data.meta.role || "") +
          (typeof sc === "number" && !isNaN(sc) ? " · Overall " + Math.round(sc) + "/100" : "") +
          (data.scoreBreakdown && data.scoreBreakdown.methodology ? " · " + data.scoreBreakdown.methodology : "") +
          " · " +
          (data.meta.model || "");
      } else {
        meta.textContent = "";
      }
    }

    lastTailorAnalysis = data || null;
  }

  function renderPolishValidation(validation, accepted) {
    var host = document.getElementById("rw-polish-validation");
    var sum = document.getElementById("rw-polish-validation-summary");
    var list = document.getElementById("rw-polish-validation-list");
    if (!host || !sum || !list) return;
    if (!validation || !validation.before || !validation.after) {
      host.hidden = true;
      sum.textContent = "";
      list.innerHTML = "";
      return;
    }

    host.hidden = false;
    sum.classList.remove("text-danger");
    sum.textContent = accepted
      ? "Rewrite accepted. Positive values mean improvement; negative values mean regression."
      : "Rewrite was not applied because guardrails detected regression.";
    if (!accepted) sum.classList.add("text-danger");

    var defs = [
      { key: "keywordMatch", label: "Keyword match" },
      { key: "roleAlignment", label: "Role alignment" },
      { key: "impactEvidence", label: "Impact evidence" },
      { key: "clarity", label: "Clarity" },
    ];
    list.innerHTML = "";
    defs.forEach(function (d) {
      var b = validation.before[d.key];
      var a = validation.after[d.key];
      if (typeof b !== "number" || typeof a !== "number" || isNaN(b) || isNaN(a)) return;
      var delta = a - b;
      var li = document.createElement("li");
      li.className = "rw-score-sub";
      var lb = document.createElement("span");
      lb.className = "rw-score-sub-label";
      lb.textContent = d.label;
      var nv = document.createElement("span");
      nv.className = "rw-score-sub-val";
      nv.textContent = String(Math.round(b)) + " → " + String(Math.round(a)) + " (" + (delta >= 0 ? "+" : "") + delta + ")";
      nv.classList.toggle("text-danger", delta < 0);
      var bw = document.createElement("div");
      bw.className = "rw-score-sub-bar-wrap";
      var bar = document.createElement("div");
      bar.className = "rw-score-sub-bar";
      bar.style.width = Math.max(0, Math.min(100, a)) + "%";
      bw.appendChild(bar);
      li.appendChild(lb);
      li.appendChild(nv);
      li.appendChild(bw);
      list.appendChild(li);
    });

    if (validation.metrics && Array.isArray(validation.metrics.missing) && validation.metrics.missing.length > 0) {
      var li2 = document.createElement("li");
      li2.className = "rw-score-sub";
      var mLb = document.createElement("span");
      mLb.className = "rw-score-sub-label";
      mLb.textContent = "Quantified metrics preserved";
      var mVal = document.createElement("span");
      mVal.className = "rw-score-sub-val text-danger";
      mVal.textContent =
        String(validation.metrics.kept || 0) +
        "/" +
        String(validation.metrics.totalBefore || 0) +
        " kept";
      li2.appendChild(mLb);
      li2.appendChild(mVal);
      list.appendChild(li2);
    }
  }

  /** Reset tailoring panel to the same empty placeholders as before any analysis. */
  function resetAnalysisToEmpty() {
    renderAnalysis({
      compatibilityExplanation: "",
      jobSummary: "",
      reasoningSummary: "",
      requirementFit: [],
      missingEmphasis: "",
      revisedBullets: [],
    });
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target.closest("[data-action]");
    if (!t) return;
    var act = t.dataset.action;
    var path = t.dataset.path || "";
    var idx = t.dataset.index != null ? parseInt(t.dataset.index, 10) : NaN;

    if (act === "edit-field") {
      editingPath = path;
      render();
      var esc = path.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      var inp =
        document.querySelector('.rw-field-shell[data-path="' + esc + '"] [data-edit-input]') ||
        document.querySelector('.rw-bullets-unified[data-path="' + esc + '"] textarea[data-edit-input]') ||
        document.querySelector(".rw-skill-chip.is-editing [data-edit-input]");
      if (inp) inp.focus();
      return;
    }

    if (act === "save-field") {
      var mBullets = path.match(/^(experience|projects)\.(\d+)\.bullets$/);
      if (mBullets) {
        var bHost = t.closest(".rw-bullets-unified");
        var bTa = bHost ? bHost.querySelector("textarea[data-edit-input]") : null;
        if (bTa) {
          var lines = bTa.value.split(/\r?\n/).map(function (x) {
            return x.trim();
          }).filter(Boolean);
          var bi = parseInt(mBullets[2], 10);
          if (mBullets[1] === "experience" && state.experience[bi]) {
            state.experience[bi].bullets = lines.length ? lines : [""];
          } else if (mBullets[1] === "projects" && state.projects[bi]) {
            state.projects[bi].bullets = lines.length ? lines : [""];
          }
        }
        editingPath = null;
        syncSourceFromState();
        render();
        return;
      }
      var host = t.closest(".rw-field-shell") || t.closest(".rw-skill-chip");
      var input = host ? host.querySelector("[data-edit-input]") : null;
      if (input && path) setByPath(state, path, input.value);
      editingPath = null;
      syncSourceFromState();
      render();
      return;
    }

    if (act === "ai-field") {
      var isBulletsBlock = /^(experience|projects)\.\d+\.bullets$/.test(path);
      openModal({
        path: path,
        label: t.dataset.label || path,
        scope: isBulletsBlock ? "bullets" : "field",
      });
      return;
    }

    if (act === "remove-education" && !isNaN(idx)) {
      state.education.splice(idx, 1);
      syncSourceFromState();
      render();
      return;
    }
    if (act === "remove-skill" && !isNaN(idx)) {
      state.skills.splice(idx, 1);
      syncSourceFromState();
      render();
      return;
    }
    if (act === "remove-project" && !isNaN(idx)) {
      state.projects.splice(idx, 1);
      syncSourceFromState();
      render();
      return;
    }
    if (act === "remove-experience" && !isNaN(idx)) {
      state.experience.splice(idx, 1);
      syncSourceFromState();
      render();
      return;
    }
    if (act === "remove-bullet" && path) {
      var m = path.match(/^experience\.(\d+)\.bullets\.(\d+)$/);
      if (m) {
        var ei = parseInt(m[1], 10);
        var bi = parseInt(m[2], 10);
        if (state.experience[ei] && state.experience[ei].bullets) state.experience[ei].bullets.splice(bi, 1);
        if (state.experience[ei] && !state.experience[ei].bullets.length) state.experience[ei].bullets = [""];
      }
      var m2 = path.match(/^projects\.(\d+)\.bullets\.(\d+)$/);
      if (m2) {
        var pi = parseInt(m2[1], 10);
        var pbi = parseInt(m2[2], 10);
        if (state.projects[pi] && state.projects[pi].bullets) state.projects[pi].bullets.splice(pbi, 1);
        if (state.projects[pi] && !state.projects[pi].bullets.length) state.projects[pi].bullets = [""];
      }
      syncSourceFromState();
      render();
      return;
    }
    if (act === "add-exp-bullet" && !isNaN(idx)) {
      if (!state.experience[idx].bullets) state.experience[idx].bullets = [];
      state.experience[idx].bullets.push("");
      editingPath = "experience." + idx + ".bullets";
      syncSourceFromState();
      render();
      var expBox = document.querySelector('.rw-bullets-unified[data-path="experience.' + idx + '.bullets"]');
      if (expBox) scrollResumeIntoView(expBox);
      else scrollResumeIntoView(document.querySelector('[data-rw-exp-index="' + idx + '"]'));
      requestAnimationFrame(function () {
        var ta = document.querySelector('.rw-bullets-unified[data-path="experience.' + idx + '.bullets"] textarea[data-edit-input]');
        if (ta) {
          ta.focus();
          ta.selectionStart = ta.selectionEnd = ta.value.length;
        }
      });
      return;
    }
    if (act === "add-project-bullet" && !isNaN(idx)) {
      if (!state.projects[idx].bullets) state.projects[idx].bullets = [];
      state.projects[idx].bullets.push("");
      editingPath = "projects." + idx + ".bullets";
      syncSourceFromState();
      render();
      var prBox = document.querySelector('.rw-bullets-unified[data-path="projects.' + idx + '.bullets"]');
      if (prBox) scrollResumeIntoView(prBox);
      else scrollResumeIntoView(document.querySelector('[data-rw-project-index="' + idx + '"]'));
      requestAnimationFrame(function () {
        var ta = document.querySelector('.rw-bullets-unified[data-path="projects.' + idx + '.bullets"] textarea[data-edit-input]');
        if (ta) {
          ta.focus();
          ta.selectionStart = ta.selectionEnd = ta.value.length;
        }
      });
      return;
    }

    if (act === "save-story-experience" && !isNaN(idx)) {
      var ex = state.experience[idx];
      if (!ex) return;
      var bullets = (ex.bullets || [])
        .map(function (b) {
          return String(b || "").trim();
        })
        .filter(Boolean);
      if (!bullets.length && !String(ex.company || "").trim() && !String(ex.role || "").trim()) {
        setSaveStatus("Add company, role, or bullets before saving a story.", true, 6000);
        return;
      }
      var raw =
        "### Resume experience\nCompany: " +
        (ex.company || "") +
        "\nRole: " +
        (ex.role || "") +
        "\nDates: " +
        (ex.dates || "") +
        "\n\n### Accomplishments\n" +
        bullets
          .map(function (b) {
            return "- " + b;
          })
          .join("\n");
      var jobSel = document.getElementById("rw-job-select");
      var jobId = (jobSel && jobSel.value) || "";
      t.disabled = true;
      fetch("/api/stories", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transformWithAi: true,
          rawText: raw,
          sourceType: "resume",
          relatedJobId: jobId || undefined,
        }),
      })
        .then(function (r) {
          return r.json().then(function (d) {
            return { ok: r.ok, d: d };
          });
        })
        .then(function (x) {
          if (!x.ok) throw new Error((x.d && x.d.details) || x.d.error || "Could not save story");
          setSaveStatus("Story saved — open Preparation Hub to review or edit.", false, 8000);
        })
        .catch(function (e) {
          setSaveStatus(e.message || "Story save failed.", true, 8000);
        })
        .finally(function () {
          t.disabled = false;
        });
      return;
    }

    if (act === "save-story-project" && !isNaN(idx)) {
      var pr = state.projects[idx];
      if (!pr) return;
      var pbullets = (pr.bullets || [])
        .map(function (b) {
          return String(b || "").trim();
        })
        .filter(Boolean);
      if (!pbullets.length && !String(pr.name || "").trim()) {
        setSaveStatus("Add project name or bullets before saving a story.", true, 6000);
        return;
      }
      var praw =
        "### Resume project\nName: " +
        (pr.name || "") +
        "\nSummary: " +
        (pr.summary || "") +
        "\n\n### Bullets\n" +
        pbullets
          .map(function (b) {
            return "- " + b;
          })
          .join("\n");
      var jobSel2 = document.getElementById("rw-job-select");
      var jobId2 = (jobSel2 && jobSel2.value) || "";
      t.disabled = true;
      fetch("/api/stories", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transformWithAi: true,
          rawText: praw,
          sourceType: "resume",
          relatedJobId: jobId2 || undefined,
        }),
      })
        .then(function (r) {
          return r.json().then(function (d) {
            return { ok: r.ok, d: d };
          });
        })
        .then(function (x) {
          if (!x.ok) throw new Error((x.d && x.d.details) || x.d.error || "Could not save story");
          setSaveStatus("Story saved — open Preparation Hub to review or edit.", false, 8000);
        })
        .catch(function (e) {
          setSaveStatus(e.message || "Story save failed.", true, 8000);
        })
        .finally(function () {
          t.disabled = false;
        });
      return;
    }

    if (act === "save-story-tailored-bullet" && t.dataset.bulletIndex != null) {
      var bix = parseInt(t.dataset.bulletIndex, 10);
      if (isNaN(bix)) return;
      var bulletTxt = (lastAnalysisForStory.revisedBullets && lastAnalysisForStory.revisedBullets[bix]) || "";
      bulletTxt = String(bulletTxt).trim();
      if (!bulletTxt) {
        setSaveStatus("Run tailoring analysis first, then save a bullet.", true, 6000);
        return;
      }
      var rawTail =
        "### Tailored resume bullet (from JD analysis)\nTarget role: " +
        (lastAnalysisForStory.jobLabel || "(no job selected)") +
        "\n\n### Suggested bullet\n" +
        bulletTxt;
      var jobSelT = document.getElementById("rw-job-select");
      var jobIdT = (jobSelT && jobSelT.value) || lastAnalysisForStory.jobId || "";
      t.disabled = true;
      fetch("/api/stories", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transformWithAi: true,
          rawText: rawTail,
          sourceType: "resume",
          relatedJobId: jobIdT || undefined,
        }),
      })
        .then(function (r) {
          return r.json().then(function (d) {
            return { ok: r.ok, d: d };
          });
        })
        .then(function (x) {
          if (!x.ok) throw new Error((x.d && x.d.details) || x.d.error || "Could not save story");
          setSaveStatus("Tailored bullet saved to Story Library (Preparation Hub).", false, 8000);
        })
        .catch(function (e) {
          setSaveStatus(e.message || "Story save failed.", true, 8000);
        })
        .finally(function () {
          t.disabled = false;
        });
      return;
    }
  });

  document.getElementById("rw-add-education") &&
    document.getElementById("rw-add-education").addEventListener("click", function () {
      var newIdx = state.education.length;
      state.education.push({ id: uid("ed"), school: "", degree: "", dates: "", notes: "" });
      syncSourceFromState();
      render();
      var eduEl = document.querySelector('[data-rw-edu-index="' + newIdx + '"]');
      if (eduEl) scrollResumeIntoView(eduEl);
      else scrollResumeSection("education");
    });
  document.getElementById("rw-add-skill") &&
    document.getElementById("rw-add-skill").addEventListener("click", function () {
      var newIdx = state.skills.length;
      state.skills.push({ id: uid("sk"), text: "" });
      editingPath = "skills." + newIdx + ".text";
      syncSourceFromState();
      render();
      var skEl = document.querySelector('[data-rw-skill-index="' + newIdx + '"]');
      if (skEl) scrollResumeIntoView(skEl);
      else scrollResumeSection("skills");
      requestAnimationFrame(function () {
        var inp = document.querySelector(".rw-skill-chip.is-editing [data-edit-input]");
        if (inp) inp.focus();
      });
    });
  document.getElementById("rw-add-project") &&
    document.getElementById("rw-add-project").addEventListener("click", function () {
      var newIdx = state.projects.length;
      state.projects.push({ id: uid("pr"), name: "", summary: "", bullets: [""] });
      syncSourceFromState();
      render();
      var prEl = document.querySelector('[data-rw-project-index="' + newIdx + '"]');
      if (prEl) scrollResumeIntoView(prEl);
      else scrollResumeSection("projects");
    });
  document.getElementById("rw-add-experience") &&
    document.getElementById("rw-add-experience").addEventListener("click", function () {
      var newIdx = state.experience.length;
      state.experience.push({ id: uid("ex"), company: "", role: "", dates: "", bullets: [""] });
      syncSourceFromState();
      render();
      var exEl = document.querySelector('[data-rw-exp-index="' + newIdx + '"]');
      if (exEl) scrollResumeIntoView(exEl);
      else scrollResumeSection("experience");
    });

  async function runSmartParse(opts) {
    opts = opts || {};
    syncStateFromSource();
    var raw = (document.getElementById("rw-source-text") && document.getElementById("rw-source-text").value) || "";
    raw = raw.trim();
    if (!raw) {
      if (!opts.silent) showError("Add resume text in Plain-text import first.");
      return "empty";
    }
    showError("");
    var loadingEl = document.getElementById("rw-loading");
    var st = document.getElementById("rw-file-status");
    if (loadingEl) {
      loadingEl.hidden = false;
      loadingEl.textContent = opts.fromFile ? "Structuring resume…" : "Structuring resume…";
    }
    if (st && opts.fromFile) {
      st.hidden = false;
      st.textContent = "Structuring with AI…";
    }
    var parseBtn = document.getElementById("rw-parse-source");
    if (parseBtn) parseBtn.disabled = true;
    try {
      var r = await fetch("/api/resume/parse-structure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ resumeText: raw }),
      });
      var data = {};
      try {
        data = await r.json();
      } catch (_) {}
      if (r.ok && data.contact) {
        state = serverPayloadToState(data, raw);
        enrichContactFromRawText(state, raw);
        editingPath = null;
        render();
        if (!opts.silent) {
          setSaveStatus(
            "Workspace updated (AI parse" + (data.model ? " · " + data.model : "") + ").",
            false,
            6000
          );
        }
        return "ok";
      }
      if (r.status === 503) {
        state = hydrateFromPlainText(raw);
        editingPath = null;
        render();
        if (!opts.silent) {
          setSaveStatus(
            "Gemini not configured — used basic parse. Set GEMINI_API_KEY for accurate sections.",
            true,
            9000
          );
        }
        return "no-key";
      }
      state = hydrateFromPlainText(raw);
      editingPath = null;
      render();
      if (!opts.silent) {
        setSaveStatus(
          "AI parse unavailable — applied basic layout. Edit cards or try again.",
          true,
          9000
        );
        var errLine =
          data && data.details ? data.error + " — " + data.details : data && data.error ? data.error : "";
        showError(errLine);
      }
      return "fallback";
    } catch (e) {
      state = hydrateFromPlainText((document.getElementById("rw-source-text") || {}).value || "");
      editingPath = null;
      render();
      if (!opts.silent) {
        setSaveStatus("Network issue — basic layout applied.", true, 7000);
        showError("Network error while parsing.");
      }
      return "net";
    } finally {
      if (loadingEl) {
        loadingEl.hidden = true;
        loadingEl.textContent = "Analyzing…";
      }
      if (st && opts.fromFile) {
        st.hidden = true;
        st.textContent = "";
      }
      if (parseBtn) parseBtn.disabled = false;
    }
  }

  document.getElementById("rw-parse-source") &&
    document.getElementById("rw-parse-source").addEventListener("click", function () {
      runSmartParse({});
    });

  /** PUT /api/resume/draft — pass "" to clear the saved copy on the server. */
  async function putResumeDraftOnServer(plainText) {
    var r = await fetch("/api/resume/draft", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ text: typeof plainText === "string" ? plainText : "" }),
    });
    var data = {};
    try {
      data = await r.json();
    } catch (_) {}
    return { ok: r.ok, data: data };
  }

  document.getElementById("rw-clear-resume") &&
    document.getElementById("rw-clear-resume").addEventListener("click", async function () {
      if (!window.confirm("Clear the workspace and remove the saved resume from your account?")) return;
      state = defaultState();
      editingPath = null;
      closeModal();
      var rq = document.getElementById("rw-modal-request");
      if (rq) rq.value = "";
      var src = document.getElementById("rw-source-text");
      if (src) src.value = "";
      var fi = document.getElementById("rw-file");
      if (fi) fi.value = "";
      var fst = document.getElementById("rw-file-status");
      if (fst) {
        fst.hidden = true;
        fst.textContent = "";
      }
      showError("");
      resetAnalysisToEmpty();
      render();
      setSaveStatus("Removing saved copy…", false, 0);
      try {
        var out = await putResumeDraftOnServer("");
        if (!out.ok) {
          setSaveStatus(
            (out.data && out.data.details) ? out.data.error + " — " + out.data.details : out.data.error || "Could not clear saved resume.",
            true,
            0
          );
          return;
        }
        setSaveStatus("Cleared — saved resume removed from your account.", false, 5000);
      } catch (e) {
        setSaveStatus("Network error while clearing saved resume.", true, 0);
      }
    });

  document.getElementById("rw-save") &&
    document.getElementById("rw-save").addEventListener("click", async function () {
      syncSourceFromState();
      var text = serializeToPlainText(state);
      var el = document.getElementById("rw-source-text");
      if (el) el.value = text;
      showError("");
      setSaveStatus("Saving…", false, 0);
      try {
        var out = await putResumeDraftOnServer(text);
        if (!out.ok) {
          setSaveStatus((out.data && out.data.details) ? out.data.error + " — " + out.data.details : out.data.error || "Save failed", true, 0);
          return;
        }
        setSaveStatus("Saved to your account.", false, 5000);
      } catch (e) {
        setSaveStatus("Network error while saving.", true, 0);
      }
    });

  function downloadResumeAsTxt() {
    syncSourceFromState();
    var text = serializeToPlainText(state);
    var blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "resume.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function downloadResumeAsPdf() {
    syncSourceFromState();
    var text = serializeToPlainText(state);
    var el = document.getElementById("rw-source-text");
    if (el) el.value = text;
    showError("");
    setSaveStatus("Saving for PDF…", false, 0);
    try {
      var rSave = await fetch("/api/resume/draft", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ text: text }),
      });
      var saveData = {};
      try {
        saveData = await rSave.json();
      } catch (_) {}
      if (!rSave.ok) {
        setSaveStatus(
          saveData && saveData.details ? saveData.error + " — " + saveData.details : saveData.error || "Save failed before PDF.",
          true,
          0
        );
        return;
      }
      setSaveStatus("", false, 0);
      var r = await fetch("/api/resume/download", { method: "GET", credentials: "same-origin" });
      if (!r.ok) {
        setSaveStatus("Could not download PDF.", true, 5000);
        return;
      }
      var blob = await r.blob();
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "resume.pdf";
      a.click();
      URL.revokeObjectURL(a.href);
      setSaveStatus("PDF downloaded.", false, 4000);
    } catch (e) {
      setSaveStatus("Network error while downloading PDF.", true, 5000);
    }
  }

  document.getElementById("rw-download") &&
    document.getElementById("rw-download").addEventListener("click", async function () {
      var fmtEl = document.getElementById("rw-download-format");
      var fmt = (fmtEl && fmtEl.value) || "txt";
      if (fmt === "pdf") {
        await downloadResumeAsPdf();
      } else {
        downloadResumeAsTxt();
      }
    });

  document.getElementById("rw-analyze") &&
    document.getElementById("rw-analyze").addEventListener("click", async function () {
      var jobSel = document.getElementById("rw-job-select");
      var jobId = (jobSel && jobSel.value) || "";
      var resumeText = getResumeTextForTailoring();
      if (!jobId) {
        showError("Select a target job first.");
        return;
      }
      if (!resumeText) {
        showError("Add resume content (or paste in Plain-text import) before running analysis.");
        return;
      }
      showError("");
      setLoading(true);
      if (typeof console !== "undefined" && console.debug) {
        console.debug("[resume] POST /api/resume/suggest", { jobId: jobId, resumeChars: resumeText.length });
      }
      try {
        var r = await fetch("/api/resume/suggest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ resumeText: resumeText, jobId: jobId }),
        });
        var textBody = await r.text();
        var data = {};
        try {
          data = textBody ? JSON.parse(textBody) : {};
        } catch (_) {
          showError(
            r.status === 413
              ? "Resume + job data exceeded the server size limit. Trim the resume or JD and try again."
              : r.status === 401
                ? "Session expired — refresh the page and sign in again."
                : "Analysis response was not valid JSON (server or network issue). Try again in a moment."
          );
          return;
        }
        if (!r.ok) {
          if (typeof console !== "undefined" && console.warn) {
            console.warn("[resume] suggest error", r.status, data);
          }
          showError((data && data.details) ? data.error + " — " + data.details : data.error || "Analysis failed.");
          return;
        }
        if (typeof console !== "undefined" && console.debug) {
          console.debug("[resume] suggest OK", {
            score: data.compatibilityScore,
            revisedBullets: (data.revisedBullets || []).length,
            model: data.meta && data.meta.model,
          });
        }
        renderAnalysis(data);
        var aside = document.getElementById("rw-analysis");
        if (aside) aside.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } catch (e) {
        if (typeof console !== "undefined" && console.warn) {
          console.warn("[resume] suggest network", e);
        }
        showError("Network error.");
      } finally {
        setLoading(false);
      }
    });

  var fileInput = document.getElementById("rw-file");
  if (fileInput) {
    fileInput.addEventListener("change", async function () {
      var f = fileInput.files && fileInput.files[0];
      if (!f) return;
      var st = document.getElementById("rw-file-status");
      if (st) {
        st.hidden = false;
        st.textContent = "Reading file…";
      }
      fileInput.disabled = true;
      try {
        var fd = new FormData();
        fd.append("file", f);
        var r = await fetch("/api/resume/extract-text", { method: "POST", body: fd, credentials: "same-origin" });
        var data = {};
        try {
          data = await r.json();
        } catch (_) {}
        if (!r.ok) {
          showError((data && data.details) ? data.error + " — " + data.details : data.error || "Could not read file.");
          return;
        }
        var tx = document.getElementById("rw-source-text");
        if (tx) tx.value = data.text || "";
        showError("");
        await runSmartParse({ silent: true, fromFile: true });
        syncSourceFromState();
        var impText = serializeToPlainText(state);
        if (tx) tx.value = impText;
        var up = await putResumeDraftOnServer(impText);
        if (!up.ok) {
          setSaveStatus(
            (up.data && up.data.details) ? up.data.error + " — " + up.data.details : up.data.error || "Imported — click Save to keep this resume on your account.",
            true,
            8000
          );
        } else {
          setSaveStatus("Imported resume saved to your account.", false, 5000);
        }
      } catch (e) {
        showError("Network error while uploading.");
      } finally {
        fileInput.disabled = false;
        fileInput.value = "";
        if (st) {
          st.hidden = true;
          st.textContent = "";
        }
      }
    });
  }

  document.getElementById("rw-modal-close") &&
    document.getElementById("rw-modal-close").addEventListener("click", closeModal);
  document.getElementById("rw-modal-cancel") &&
    document.getElementById("rw-modal-cancel").addEventListener("click", closeModal);
  document.getElementById("rw-modal-backdrop") &&
    document.getElementById("rw-modal-backdrop").addEventListener("click", closeModal);
  document.getElementById("rw-modal-submit") &&
    document.getElementById("rw-modal-submit").addEventListener("click", async function () {
      var rq = document.getElementById("rw-modal-request");
      var instruction = rq && rq.value ? rq.value.trim() : "";

      if (aiModal.scope === "resume") {
        var resumeText = getResumeTextForTailoring();
        if (!resumeText) {
          showError("Add resume content before polishing.");
          return;
        }
        var jobSelForRewrite = document.getElementById("rw-job-select");
        var selectedJobId = String((jobSelForRewrite && jobSelForRewrite.value) || "").trim();
        if (aiModal.mode === "tailor" && !selectedJobId) {
          showError("Select a target job before using Tailor for This Job.");
          return;
        }
        var matchedSkills = [];
        var requirementFit = [];
        var missingEmphasis = "";
        if (lastTailorAnalysis && typeof lastTailorAnalysis === "object") {
          (lastTailorAnalysis.requirementFit || []).forEach(function (r) {
            if (!r || !r.requirement) return;
            requirementFit.push({
              requirement: String(r.requirement || ""),
              fit: r.fit === "strong" || r.fit === "partial" || r.fit === "missing" ? r.fit : "partial",
              evidence: String(r.evidence || ""),
            });
            if (r.fit === "strong") matchedSkills.push(String(r.requirement || ""));
          });
          missingEmphasis = String(lastTailorAnalysis.missingEmphasis || "");
        }
        showError("");
        setLoading(true);
        if (typeof console !== "undefined" && console.debug) {
          console.debug("[resume] POST /api/resume/ai-rewrite (full resume)", {
            chars: resumeText.length,
            mode: aiModal.mode,
            jobId: selectedJobId || null,
          });
        }
        try {
          var r = await fetch("/api/resume/ai-rewrite", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              scope: "resume",
              mode: aiModal.mode,
              jobId: selectedJobId || undefined,
              analysisContext: {
                matchedSkills: matchedSkills,
                missingEmphasis: missingEmphasis,
                requirementFit: requirementFit,
              },
              text: resumeText,
              instruction: instruction,
            }),
          });
          var data = {};
          try {
            data = await r.json();
          } catch (_) {}
          if (!r.ok) {
            showError((data && data.details) ? data.error + " — " + data.details : data.error || "Rewrite failed.");
            return;
          }
          renderPolishValidation(data.validation || null, data.accepted !== false);
          if (data.accepted === false) {
            setSaveStatus(
              "Rewrite blocked: it weakened key dimensions (see Last polish validation)." +
                (data.model ? " · " + data.model : ""),
              true,
              14000
            );
            return;
          }
          var el = document.getElementById("rw-source-text");
          if (el) el.value = data.revisedText || "";
          closeModal();
          editingPath = null;
          await runSmartParse({ silent: true });
          var deltas = [];
          if (data.validation && data.validation.delta) {
            var dv = data.validation.delta;
            if (typeof dv.keywordMatch === "number") deltas.push("keyword " + (dv.keywordMatch >= 0 ? "+" : "") + dv.keywordMatch);
            if (typeof dv.roleAlignment === "number")
              deltas.push("alignment " + (dv.roleAlignment >= 0 ? "+" : "") + dv.roleAlignment);
            if (typeof dv.impactEvidence === "number")
              deltas.push("impact " + (dv.impactEvidence >= 0 ? "+" : "") + dv.impactEvidence);
            if (typeof dv.clarity === "number") deltas.push("clarity " + (dv.clarity >= 0 ? "+" : "") + dv.clarity);
          }
          setSaveStatus(
            (aiModal.mode === "tailor" ? "Tailored for selected job" : "Clarity improved") +
              (deltas.length ? " · " + deltas.join(" · ") : "") +
              (data.model ? " · " + data.model : "") +
              ". Review sections, then save if it looks right.",
            false,
            14000
          );
        } catch (e) {
          showError("Network error while rewriting.");
        } finally {
          setLoading(false);
        }
        return;
      }

      if (aiModal.scope === "bullets" && aiModal.path) {
        var arr = getByPath(state, aiModal.path);
        var joined = Array.isArray(arr) ? arr.map(String).join("\n") : "";
        if (!joined.trim()) {
          showError("Add bullet text before using AI on this block.");
          return;
        }
        showError("");
        setLoading(true);
        try {
          var r2 = await fetch("/api/resume/ai-rewrite", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ scope: "snippet", text: joined, instruction: instruction }),
          });
          var data2 = {};
          try {
            data2 = await r2.json();
          } catch (_) {}
          if (!r2.ok) {
            showError(
              (data2 && data2.details) ? data2.error + " — " + data2.details : data2.error || "Rewrite failed."
            );
            return;
          }
          var newLines = String(data2.revisedText || "")
            .split(/\r?\n/)
            .map(function (x) {
              return x.trim();
            })
            .filter(Boolean);
          var m = aiModal.path.match(/^(experience|projects)\.(\d+)\.bullets$/);
          if (m) {
            var ix = parseInt(m[2], 10);
            if (m[1] === "experience" && state.experience[ix]) {
              state.experience[ix].bullets = newLines.length ? newLines : [""];
            } else if (m[1] === "projects" && state.projects[ix]) {
              state.projects[ix].bullets = newLines.length ? newLines : [""];
            }
          }
          closeModal();
          syncSourceFromState();
          render();
          setSaveStatus("Accomplishments updated with AI.", false, 7000);
        } catch (e2) {
          showError("Network error while rewriting.");
        } finally {
          setLoading(false);
        }
        return;
      }

      if (aiModal.scope === "field" && aiModal.path) {
        var cur = getByPath(state, aiModal.path);
        var asText = cur == null ? "" : typeof cur === "string" ? cur : String(cur);
        if (!asText.trim()) {
          showError("Add text to this field before using AI.");
          return;
        }
        showError("");
        setLoading(true);
        try {
          var r3 = await fetch("/api/resume/ai-rewrite", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ scope: "snippet", text: asText, instruction: instruction }),
          });
          var data3 = {};
          try {
            data3 = await r3.json();
          } catch (_) {}
          if (!r3.ok) {
            showError(
              (data3 && data3.details) ? data3.error + " — " + data3.details : data3.error || "Rewrite failed."
            );
            return;
          }
          setByPath(state, aiModal.path, String(data3.revisedText || "").trim());
          closeModal();
          syncSourceFromState();
          render();
          setSaveStatus("Field updated with AI.", false, 6000);
        } catch (e3) {
          showError("Network error while rewriting.");
        } finally {
          setLoading(false);
        }
        return;
      }

      closeModal();
    });

  document.getElementById("rw-ai-improve-clarity") &&
    document.getElementById("rw-ai-improve-clarity").addEventListener("click", function () {
      syncSourceFromState();
      openModal({ path: "", label: "Full resume", scope: "resume", mode: "clarity" });
    });

  document.getElementById("rw-ai-tailor-job") &&
    document.getElementById("rw-ai-tailor-job").addEventListener("click", function () {
      syncSourceFromState();
      openModal({ path: "", label: "Full resume", scope: "resume", mode: "tailor" });
    });

  var INTERVIEW_JOB_STORAGE_KEY = "ascend:interviewTargetJobId";

  function persistResumeJobForInterview(jobId) {
    try {
      var j = String(jobId || "").trim();
      if (j) sessionStorage.setItem(INTERVIEW_JOB_STORAGE_KEY, j);
      else sessionStorage.removeItem(INTERVIEW_JOB_STORAGE_KEY);
    } catch (_) {}
  }

  function syncResumePracticeInterviewButton() {
    var btn = document.getElementById("rw-practice-interview");
    var jobSel = document.getElementById("rw-job-select");
    if (!btn || !jobSel) return;
    var jobId = (jobSel.value || "").trim();
    if (jobId) {
      btn.href = "/interview?job=" + encodeURIComponent(jobId);
      btn.removeAttribute("aria-disabled");
      btn.classList.remove("is-disabled");
      btn.removeAttribute("tabindex");
      btn.title =
        "Open Interview with this job pre-selected (works in a new tab — the link always includes the job).";
      persistResumeJobForInterview(jobId);
    } else {
      btn.href = "#";
      btn.setAttribute("aria-disabled", "true");
      btn.classList.add("is-disabled");
      btn.setAttribute("tabindex", "-1");
      btn.title = "Select a target job first";
      persistResumeJobForInterview("");
    }
  }

  var practiceBtn = document.getElementById("rw-practice-interview");
  if (practiceBtn) {
    practiceBtn.addEventListener("click", function (e) {
      var jobSel = document.getElementById("rw-job-select");
      var jobId = String((jobSel && jobSel.value) || "").trim();
      if (!jobId) {
        e.preventDefault();
      }
    });
  }

  var rwJobSel = document.getElementById("rw-job-select");
  if (rwJobSel) {
    rwJobSel.addEventListener("change", syncResumePracticeInterviewButton);
  }

  var params = new URLSearchParams(window.location.search);
  var job = params.get("job");
  if (job) {
    var sel = document.getElementById("rw-job-select");
    if (sel) {
      var jt = String(job).trim();
      sel.value = jt;
      if (sel.value !== jt) sel.value = "";
    }
  }

  syncResumePracticeInterviewButton();

  render();
})();
