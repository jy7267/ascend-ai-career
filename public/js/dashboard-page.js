/**
 * Dashboard: live refresh via GET /api/dashboard/data (same payload as server-rendered page).
 */
(function () {
  function setResumeStatus(el, hasResume) {
    if (!el) return;
    if (hasResume) {
      el.innerHTML = 'Yes — <a href="/resume">Edit on Resume</a>';
    } else {
      el.innerHTML = 'None yet — <a href="/resume">Add your resume</a>';
    }
  }

  function updateJobStats(jobStats) {
    if (!jobStats) return;
    document.querySelectorAll("[data-dashboard-stat]").forEach(function (node) {
      var key = node.getAttribute("data-dashboard-stat");
      if (key && jobStats[key] !== undefined) node.textContent = jobStats[key];
    });
  }

  function renderIdeasCard(coaching) {
    var subEl = document.getElementById("dashboard-ideas-subtitle");
    var bodyEl = document.getElementById("dashboard-ideas-body");
    if (!bodyEl) return;

    if (subEl) {
      if (coaching.stats) {
        var j = coaching.stats.trackedJobs;
        var a = coaching.stats.attempts;
        subEl.textContent =
          "From your tracker (" +
          j +
          " job" +
          (j === 1 ? "" : "s") +
          ") and " +
          a +
          " scored interview " +
          (a === 1 ? "attempt" : "attempts") +
          ".";
      } else {
        subEl.textContent =
          "Add jobs and run scored interview practice to see prompts based on your weakest dimensions and pipeline stage.";
      }
    }

    bodyEl.innerHTML = "";
    var ideas = coaching.practiceIdeas || [];
    if (ideas.length) {
      var row = document.createElement("div");
      row.className = "tag-row";
      ideas.forEach(function (item) {
        var span = document.createElement("span");
        span.className = "tag tag-soft";
        span.textContent = item.text || "";
        row.appendChild(span);
      });
      bodyEl.appendChild(row);
    } else {
      var p = document.createElement("p");
      p.className = "text-muted text-small mb-0";
      p.textContent =
        coaching.practiceIdeasEmpty ||
        "Add jobs and interview practice to see ideas tailored to your data.";
      bodyEl.appendChild(p);
    }
  }

  function renderNextCard(coaching) {
    var host = document.getElementById("dashboard-next-body");
    if (!host) return;
    host.innerHTML = "";

    var step = coaching.nextStep;
    if (step && step.title && step.primaryHref && step.primaryLabel) {
      var title = document.createElement("p");
      title.className = "card-subtitle mb-2";
      title.textContent = step.title;
      host.appendChild(title);

      var body = document.createElement("p");
      body.className = "rec-text";
      body.textContent = step.body || "";
      host.appendChild(body);

      var actions = document.createElement("div");
      actions.className = "row-actions";

      var a1 = document.createElement("a");
      a1.className = "btn btn-primary";
      a1.href = step.primaryHref;
      a1.textContent = step.primaryLabel;
      actions.appendChild(a1);

      if (step.secondaryHref && step.secondaryLabel) {
        var a2 = document.createElement("a");
        a2.className = "btn btn-secondary";
        a2.href = step.secondaryHref;
        a2.textContent = step.secondaryLabel;
        actions.appendChild(a2);
      }
      host.appendChild(actions);
    } else {
      var empty = document.createElement("p");
      empty.className = "text-muted text-small mb-0";
      empty.textContent =
        coaching.nextStepEmpty ||
        "Add jobs and practice sessions to get a concrete next step suggestion.";
      host.appendChild(empty);
    }
  }

  function applyDashboardPayload(data) {
    if (!data || !data.profile) return;

    var ta = document.getElementById("profile-targetRoles");
    if (ta && data.profile.targetRoles !== undefined) {
      ta.value = data.profile.targetRoles;
    }

    setResumeStatus(document.getElementById("dashboard-resume-status"), !!data.profile.hasResume);

    updateJobStats(data.jobStats);
    if (data.coaching) {
      renderIdeasCard(data.coaching);
      renderNextCard(data.coaching);
    }
  }

  window.refreshDashboard = function (opts) {
    opts = opts || {};
    var btn = document.getElementById("dashboard-refresh-btn");
    var statusEl = document.getElementById("dashboard-refresh-status");
    if (btn && !opts.silent) {
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
    }
    if (statusEl && !opts.silent) {
      statusEl.hidden = false;
      statusEl.textContent = "Refreshing…";
      statusEl.classList.remove("text-danger");
    }

    return fetch("/api/dashboard/data", { credentials: "same-origin" })
      .then(function (r) {
        return r.json().then(function (j) {
          return { ok: r.ok, body: j };
        });
      })
      .then(function (result) {
        if (!result.ok || !result.body || result.body.error) {
          throw new Error((result.body && result.body.error) || "Could not load dashboard.");
        }
        applyDashboardPayload(result.body);
        if (statusEl && !opts.silent) {
          statusEl.textContent = "Updated.";
          setTimeout(function () {
            statusEl.hidden = true;
            statusEl.textContent = "";
          }, 2500);
        }
      })
      .catch(function () {
        if (statusEl && !opts.silent) {
          statusEl.hidden = false;
          statusEl.textContent = "Could not refresh. Try again.";
          statusEl.classList.add("text-danger");
        }
      })
      .finally(function () {
        if (btn && !opts.silent) {
          btn.disabled = false;
          btn.removeAttribute("aria-busy");
        }
      });
  };

  document.addEventListener("DOMContentLoaded", function () {
    var btn = document.getElementById("dashboard-refresh-btn");
    if (btn) {
      btn.addEventListener("click", function () {
        window.refreshDashboard({ silent: false });
      });
    }
    window.refreshDashboard({ silent: true });
  });
})();
