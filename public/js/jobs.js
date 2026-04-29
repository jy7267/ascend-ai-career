/**
 * Jobs page: list/detail (editable) + PATCH job + status + delete + Add Job form.
 * Reads initial data from #jobs-data (JSON) and uses existing /api/jobs routes.
 */
(function () {
  var dataEl = document.getElementById("jobs-data");
  if (!dataEl) return;

  var jobs = [];
  try {
    jobs = JSON.parse(dataEl.textContent || "[]");
  } catch (e) {
    jobs = [];
  }

  var allowed = window.__ALLOWED_STATUSES__ || [];
  var selectedId = jobs[0] ? jobs[0].id : null;

  var tbody = document.getElementById("jobs-tbody");
  var detailEmpty = document.getElementById("detail-empty");
  var detailContent = document.getElementById("detail-content");
  var detailCompany = document.getElementById("detail-company");
  var detailRole = document.getElementById("detail-role");
  var detailJd = document.getElementById("detail-jd");
  var detailNotes = document.getElementById("detail-notes");
  var detailStatus = document.getElementById("detail-status");
  var detailMsg = document.getElementById("detail-msg");
  var linkResume = document.getElementById("link-resume");
  var linkInterview = document.getElementById("link-interview");
  var linkReplay = document.getElementById("link-replay");
  var countLabel = document.getElementById("jobs-count-label");
  var detailContext = document.getElementById("detail-context");

  function esc(s) {
    var d = document.createElement("div");
    d.textContent = s;
    return d.innerHTML;
  }

  function renderTable() {
    if (!tbody) return;
    if (!jobs.length) {
      tbody.innerHTML =
        '<tr><td colspan="5" class="table-empty">No jobs yet — add one below.</td></tr>';
      return;
    }
    tbody.innerHTML = jobs
      .map(function (j, idx) {
        var sel = j.id === selectedId ? " is-selected" : "";
        var dt = new Date(j.updatedAt).toLocaleString();
        return (
          '<tr class="job-row' +
          sel +
          '" data-job-id="' +
          esc(j.id) +
          '" tabindex="0"><td>' +
          esc(j.company) +
          "</td><td>" +
          esc(j.role) +
          '</td><td><span class="badge badge-status">' +
          esc(j.status) +
          '</span></td><td class="text-muted text-small">' +
          esc(dt) +
          '</td><td class="td-actions"><button type="button" class="btn btn-ghost btn-sm job-delete text-danger" data-job-id="' +
          esc(j.id) +
          '">Delete</button></td></tr>'
        );
      })
      .join("");
    if (countLabel) countLabel.textContent = jobs.length + " total";
  }

  function setDetailContext() {
    if (!detailContext) return;
    var j = jobs.find(function (x) {
      return x.id === selectedId;
    });
    if (!j) {
      detailContext.textContent = jobs.length
        ? "Select a job from the list to edit it."
        : "No jobs yet — add one below, then you can edit it here.";
      return;
    }
    detailContext.textContent = j.role + " · " + j.company;
  }

  function fillStatusSelect(current) {
    if (!detailStatus) return;
    detailStatus.innerHTML = allowed
      .map(function (s) {
        return '<option value="' + s + '"' + (s === current ? " selected" : "") + ">" + s + "</option>";
      })
      .join("");
  }

  function renderDetail() {
    var j = jobs.find(function (x) {
      return x.id === selectedId;
    });
    if (!j) {
      detailEmpty.hidden = !jobs.length;
      detailContent.hidden = true;
      detailContent.setAttribute("hidden", "hidden");
      if (detailCompany) detailCompany.value = "";
      if (detailRole) detailRole.value = "";
      if (detailJd) detailJd.value = "";
      if (detailNotes) detailNotes.value = "";
      if (detailStatus) detailStatus.innerHTML = "";
      setDetailContext();
      return;
    }
    detailEmpty.hidden = true;
    detailContent.hidden = false;
    detailContent.removeAttribute("hidden");
    var ok = document.getElementById("detail-success");
    if (ok) ok.hidden = true;
    if (detailMsg) detailMsg.hidden = true;
    if (detailCompany) detailCompany.value = j.company || "";
    if (detailRole) detailRole.value = j.role || "";
    if (detailJd) detailJd.value = j.jd || "";
    if (detailNotes) detailNotes.value = j.notes || "";
    fillStatusSelect(j.status);
    if (linkResume) linkResume.href = "/resume?job=" + encodeURIComponent(j.id);
    if (linkInterview) linkInterview.href = "/interview?job=" + encodeURIComponent(j.id);
    if (linkReplay) linkReplay.href = "/replay?job=" + encodeURIComponent(j.id);
    setDetailContext();
  }

  function selectJob(id) {
    selectedId = id;
    renderTable();
    renderDetail();
  }

  async function refreshJobsFromServer() {
    var r = await fetch("/api/jobs", { credentials: "same-origin" });
    var data = {};
    try {
      data = await r.json();
    } catch (_) {}
    if (!r.ok) return;
    jobs = data.jobs || [];
    if (!jobs.length) {
      selectedId = null;
    } else if (selectedId && !jobs.some(function (x) { return x.id === selectedId; })) {
      selectedId = jobs[0] ? jobs[0].id : null;
    }
    renderTable();
    renderDetail();
  }

  if (tbody) {
    tbody.addEventListener("click", async function (e) {
      var delBtn = e.target.closest(".job-delete");
      if (delBtn) {
        e.stopPropagation();
        var delId = delBtn.getAttribute("data-job-id");
        var r = await fetch("/api/jobs/" + encodeURIComponent(delId), {
          method: "DELETE",
          credentials: "same-origin",
        });
        if (r.ok) {
          await refreshJobsFromServer();
        } else {
          var err = {};
          try {
            err = await r.json();
          } catch (_) {}
          window.alert(err.error || "Could not delete job.");
        }
        return;
      }
      var tr = e.target.closest(".job-row");
      if (!tr) return;
      selectJob(tr.getAttribute("data-job-id"));
    });
  }

  document.getElementById("btn-save-status")?.addEventListener("click", async function () {
    if (!selectedId || !detailStatus) return;
    detailMsg.hidden = true;
    var ok = document.getElementById("detail-success");
    if (ok) ok.hidden = true;
    var status = detailStatus.value;
    var r = await fetch("/api/jobs/" + encodeURIComponent(selectedId) + "/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ status: status }),
    });
    var data = {};
    try {
      data = await r.json();
    } catch (_) {}
    if (!r.ok) {
      detailMsg.textContent = (data && data.details) ? data.error + " — " + data.details : (data.error || "Update failed.");
      detailMsg.hidden = false;
      return;
    }
    var updated = data.job;
    if (updated) {
      var idx = jobs.findIndex(function (x) {
        return x.id === updated.id;
      });
      if (idx >= 0) jobs[idx] = updated;
    }
    jobs.sort(function (a, b) {
      return new Date(b.updatedAt) - new Date(a.updatedAt);
    });
    renderTable();
    renderDetail();
    if (ok) {
      ok.hidden = false;
      setTimeout(function () {
        ok.hidden = true;
      }, 2200);
    }
  });

  document.getElementById("btn-save-job")?.addEventListener("click", async function () {
    if (!selectedId || !detailStatus || !detailCompany || !detailRole || !detailJd || !detailNotes) return;
    detailMsg.hidden = true;
    var ok = document.getElementById("detail-success");
    if (ok) ok.hidden = true;
    var company = detailCompany.value.trim();
    var role = detailRole.value.trim();
    var jd = detailJd.value.trim();
    var notes = detailNotes.value.trim();
    var status = detailStatus.value;
    if (!company || !role || !jd) {
      detailMsg.textContent = "Company, role, and job description cannot be empty.";
      detailMsg.hidden = false;
      return;
    }
    var r = await fetch("/api/jobs/" + encodeURIComponent(selectedId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        company: company,
        role: role,
        jd: jd,
        notes: notes,
        status: status,
      }),
    });
    var data = {};
    try {
      data = await r.json();
    } catch (_) {}
    if (!r.ok) {
      detailMsg.textContent = (data && data.details) ? data.error + " — " + data.details : (data.error || "Update failed.");
      detailMsg.hidden = false;
      return;
    }
    var updated = data.job;
    if (updated) {
      var idx = jobs.findIndex(function (x) {
        return x.id === updated.id;
      });
      if (idx >= 0) jobs[idx] = updated;
    }
    jobs.sort(function (a, b) {
      return new Date(b.updatedAt) - new Date(a.updatedAt);
    });
    renderTable();
    renderDetail();
    if (ok) {
      ok.hidden = false;
      setTimeout(function () {
        ok.hidden = true;
      }, 2200);
    }
  });

  document.getElementById("add-job-form")?.addEventListener("submit", async function (e) {
    e.preventDefault();
    var msg = document.getElementById("add-job-msg");
    msg.hidden = true;
    var company = document.getElementById("add-company").value.trim();
    var role = document.getElementById("add-role").value.trim();
    var jd = document.getElementById("add-jd").value.trim();
    var status = document.getElementById("add-status").value;
    var notes = document.getElementById("add-notes").value.trim();
    if (!company || !role || !jd) {
      msg.textContent = "Company, role, and JD are required.";
      msg.hidden = false;
      return;
    }
    var payload = { company: company, role: role, jd: jd, status: status };
    if (notes) payload.notes = notes;
    var r = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload),
    });
    var data = {};
    try {
      data = await r.json();
    } catch (_) {}
    if (!r.ok) {
      msg.textContent =
        data && data.details ? data.error + " — " + data.details : data.error || "Could not create job.";
      msg.hidden = false;
      return;
    }
    var newId = data.job && data.job.id;
    await refreshJobsFromServer();
    if (newId) {
      selectedId = newId;
    }
    renderTable();
    renderDetail();
    e.target.reset();
    var statusSel = document.getElementById("add-status");
    if (statusSel) {
      var opts = statusSel.querySelectorAll("option");
      for (var i = 0; i < opts.length; i++) {
        if (opts[i].value === "saved") {
          statusSel.selectedIndex = i;
          break;
        }
      }
    }
  });

  renderTable();
  renderDetail();
})();
