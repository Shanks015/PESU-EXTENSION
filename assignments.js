// Assignment submission status tracker for PESU Academy.
// Adds a "My Status" column + filter summary bar on the Assignments table
// (#studntAsignmntId) and a status reminder banner inside the submission modal,
// distinguishing Submitted, Saved Draft (Not Submitted), Empty, and Not Done.
(function () {
  "use strict";

  if (window.__pesuAssignmentsTracker) return;
  window.__pesuAssignmentsTracker = true;

  const STYLE_ID = "pesu-assign-style";
  const BAR_ID = "pesu-assign-bar";
  const COL_ATTR = "data-pesu-assign-col";
  const DETAIL_ATTR = "data-pesu-assign-detail";
  const MODAL_BANNER_ID = "pesu-assign-modal-banner";
  const CACHE_KEY = "pesuAssignStatusCacheV1";
  const CACHE_MAX_ENTRIES = 120;
  const TTL_ACTIVE_MS = 3 * 60 * 1000;
  const TTL_DONE_MS = 24 * 60 * 60 * 1000;
  const FAILED_COOLDOWN_MS = 30 * 1000;
  const IST_OFFSET_MS = 5.5 * 3600 * 1000;

  const state = {
    cache: {}, // assignmentId -> detail record
    cacheLoaded: false,
    filter: "all", // "all" | "draft" | "not_done" | "submitted" | "empty"
    expandedId: null,
    inFlight: new Set(),
    queuedIds: new Set(),
    pendingQueue: [],
    failedUntil: {}, // assignmentId -> timestamp ms
    drainActive: false,
    sessionStopped: false,
  };

  /* ───────────── helpers ───────────── */

  function cleanText(v) {
    return String(v == null ? "" : v).replace(/\s+/g, " ").trim();
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function decodeHtmlEntities(str) {
    const raw = String(str || "");
    if (!raw || raw.indexOf("&") < 0) return raw;
    const area = document.createElement("textarea");
    area.innerHTML = raw;
    return area.value;
  }

  function stripAnswerText(raw) {
    let txt = String(raw == null ? "" : raw).trim();
    if (!txt || txt === "0") return "";
    if (/%3C|%20|%3E/i.test(txt)) {
      try {
        txt = decodeURIComponent(txt);
      } catch {
        /* leave as-is */
      }
    }
    txt = txt.replace(/<[^>]*>/g, " ");
    txt = decodeHtmlEntities(txt).replace(/\u00a0/g, " ");
    return cleanText(txt);
  }

  function parseTakeAssignmentArgs(onclickStr) {
    const m = String(onclickStr || "").match(/takeAssignment\s*\(([^)]+)\)/);
    if (!m) return null;
    const parts = m[1].split(",").map((s) => s.trim().replace(/^['"]|['"]$/g, ""));
    if (!parts[0]) return null;
    const toOptNum = (v) => {
      if (v === undefined || v === null || v === "" || /^null$/i.test(v)) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    return {
      id: String(parts[0]),
      assignmentStatus: parts[1] ?? "1",
      evaluateStatus: parts[2] ?? "0",
      statusForPending: parts[3] ?? "-1",
      statusForClose: parts[4] ?? "-1",
      submittedStatus: toOptNum(parts[5]),
    };
  }

  function parsePesuDateTimeIst(str) {
    const m = cleanText(str).match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (!m) return 0;
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10) - 1;
    const d = parseInt(m[3], 10);
    const h = m[4] ? parseInt(m[4], 10) : 23;
    const min = m[5] ? parseInt(m[5], 10) : 59;
    return Date.UTC(y, mo, d, h, min, 0) - IST_OFFSET_MS;
  }

  function formatDueHint(endDateStr, windowStatus) {
    const ws = cleanText(windowStatus).toLowerCase();
    if (ws.includes("closed")) return "";
    const dueMs = parsePesuDateTimeIst(endDateStr);
    if (!dueMs) return "";
    const diffMs = dueMs - Date.now();
    if (diffMs <= 0) return "Past due time";
    const mins = Math.floor(diffMs / 60000);
    if (mins < 60) return `Due in ${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 48) return `Due in ${hrs}h`;
    const days = Math.floor(hrs / 24);
    return `Due in ${days}d`;
  }

  function classifySubmission(info) {
    const ss = info.submittedStatus;
    const hasWork = Boolean(
      (info.uploadedFiles && info.uploadedFiles.length > 0) ||
        info.answerText ||
        info.commentText ||
        info.uploadedStudFileId ||
        info.deleteLinkSeen
    );
    if (ss === 1) {
      return hasWork ? "submitted" : "empty_submitted";
    }
    if (ss === 2) {
      return "resubmit";
    }
    if (hasWork || info.answerId > 0) {
      return hasWork ? "draft" : "not_done";
    }
    return "not_done";
  }

  function extractJsonField(scriptText, key) {
    const re = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`);
    const m = scriptText.match(re);
    if (!m) return "";
    try {
      return JSON.parse(`"${m[1]}"`);
    } catch {
      return m[1];
    }
  }

  function parseAssignmentDetailHtml(html, fallbackSubmitted) {
    const text = String(html || "");
    if (!text) return { error: "EMPTY" };
    if (/^ERROR_/i.test(text.trim()) || (/<input[^>]+type\s*=\s*["']?password/i.test(text) && /sign\s*in|log\s*in/i.test(text))) {
      return { error: "SESSION_EXPIRED" };
    }

    const doc = new DOMParser().parseFromString(text, "text/html");
    const submitEl = doc.getElementById("submitStatus");
    const rawSubmitVal = submitEl ? cleanText(submitEl.getAttribute("value") || submitEl.value) : "";
    const parsedSs = rawSubmitVal !== "" && !/^null$/i.test(rawSubmitVal) && Number.isFinite(Number(rawSubmitVal))
      ? Number(rawSubmitVal)
      : fallbackSubmitted;

    const answerIdEl = doc.getElementById("answerId");
    const answerId = Number((answerIdEl && (answerIdEl.getAttribute("value") || answerIdEl.value)) || 0) || 0;

    const studFileEl = doc.getElementById("uploadedStudFile");
    const uploadedStudFileId = cleanText(studFileEl && (studFileEl.getAttribute("value") || studFileEl.value));

    // Collect student's uploaded filenames from "Uploaded Materials" fieldset or studentAssignmentPrintView links
    const uploadedFiles = [];
    const seenFiles = new Set();
    const pushFile = (name) => {
      const clean = cleanText(name);
      if (!clean || /^(no files?|no data|none|-)$/i.test(clean) || seenFiles.has(clean)) return;
      seenFiles.add(clean);
      uploadedFiles.push(clean);
    };

    const fieldsets = Array.from(doc.querySelectorAll("fieldset"));
    const studentFieldset = fieldsets.find((fs) => {
      const leg = fs.querySelector("legend");
      return leg && /uploaded\s*materials/i.test(cleanText(leg.textContent));
    });
    // A Delete affordance only exists next to a file PESU already stored, so it
    // is evidence of an upload even when the filename itself never parses.
    let deleteLinkSeen = false;
    if (studentFieldset) {
      studentFieldset.querySelectorAll("a").forEach((a) => {
        const href = a.getAttribute("href") || "";
        if (/delete/i.test(a.getAttribute("title") || "")) {
          deleteLinkSeen = true;
          return;
        }
        if (/studentAssignmentPrintView/i.test(href) || cleanText(a.textContent)) {
          pushFile(a.textContent);
        }
      });
      if (!uploadedFiles.length) {
        studentFieldset.querySelectorAll("tbody tr").forEach((tr) => {
          const td = tr.cells && tr.cells[1];
          if (td) pushFile(td.textContent);
        });
      }
    }
    if (!uploadedFiles.length) {
      doc.querySelectorAll('a[href*="studentAssignmentPrintView"]').forEach((a) => pushFile(a.textContent));
    }
    if (!deleteLinkSeen) {
      // Scoped to title/href so a stray "Delete" label in prose cannot promote
      // an untouched assignment to a saved draft.
      deleteLinkSeen = Array.from(doc.querySelectorAll("a")).some((a) =>
        /delete/i.test(`${a.getAttribute("title") || ""} ${a.getAttribute("href") || ""}`)
      );
    }

    // Collect written answer & student comments from DOM + embedded script json
    let scriptBlob = "";
    doc.querySelectorAll("script").forEach((s) => {
      scriptBlob += "\n" + (s.textContent || "");
    });

    const ansHidden = doc.getElementById("stu_answer_1");
    const ansBox = doc.getElementById("stu_answer");
    const rawJsonAns = extractJsonField(scriptBlob, "answer");
    const rawAns =
      rawJsonAns ||
      (ansHidden && (ansHidden.getAttribute("value") || ansHidden.value)) ||
      (ansBox && ansBox.innerHTML) ||
      "";
    const answerText = stripAnswerText(rawAns);

    const cmEl = doc.getElementById("stdntcomments");
    const rawJsonComments = extractJsonField(scriptBlob, "comments");
    const commentText = stripAnswerText((cmEl && (cmEl.value || cmEl.textContent)) || rawJsonComments || "");

    const createdDate = extractJsonField(scriptBlob, "createdDate");
    const modifiedDate = extractJsonField(scriptBlob, "modifiedDate");
    const timestamp = cleanText(modifiedDate || createdDate);

    const info = {
      submittedStatus: parsedSs,
      answerId,
      uploadedStudFileId,
      uploadedFiles,
      deleteLinkSeen,
      answerText: answerText.slice(0, 180),
      commentText: commentText.slice(0, 140),
      timestamp,
      checkedAt: Date.now(),
    };
    info.kind = classifySubmission(info);
    return info;
  }

  /* ───────────── storage cache ───────────── */

  function loadCache() {
    if (state.cacheLoaded) return Promise.resolve(state.cache);
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get({ [CACHE_KEY]: {} }, (res) => {
          state.cache = (res && res[CACHE_KEY]) || {};
          state.cacheLoaded = true;
          resolve(state.cache);
        });
      } catch {
        state.cacheLoaded = true;
        resolve(state.cache);
      }
    });
  }

  let saveTimer = 0;
  function scheduleSaveCache() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      try {
        const keys = Object.keys(state.cache);
        if (keys.length > CACHE_MAX_ENTRIES) {
          keys
            .sort((a, b) => (state.cache[a]?.checkedAt || 0) - (state.cache[b]?.checkedAt || 0))
            .slice(0, keys.length - CACHE_MAX_ENTRIES)
            .forEach((k) => delete state.cache[k]);
        }
        chrome.storage.local.set({ [CACHE_KEY]: state.cache });
      } catch {
        /* ignore storage failures */
      }
    }, 300);
  }

  function isCacheFresh(entry, meta, windowStatus) {
    if (!entry || !entry.checkedAt) return false;
    // The row only carries what PESU rendered at page load: an empty
    // submittedStatus parses to null while the detail page answers 0 for the
    // same draft, so strict equality never settles and every render refetches.
    // Only the row being *ahead* of the cache should invalidate it.
    const rowAhead =
      (meta.submittedStatus === 1 || meta.submittedStatus === 2) &&
      entry.submittedStatus !== meta.submittedStatus;
    if (rowAhead) return false;
    const isClosed = /closed/i.test(cleanText(windowStatus));
    const ttl = entry.submittedStatus === 1 && isClosed ? TTL_DONE_MS : TTL_ACTIVE_MS;
    return Date.now() - entry.checkedAt < ttl;
  }

  /* ───────────── styles ───────────── */

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      #${BAR_ID} {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin: 0 0 12px;
        padding: 10px 12px;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 6px;
        font-size: 12.5px;
      }
      html.pesu-dark-mode #${BAR_ID} {
        background: #212226;
        border-color: #34363b;
        color: #e7e6e1;
      }
      .pesu-as-chips {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .pesu-as-chip {
        appearance: none;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #334155;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        line-height: 1.3;
      }
      .pesu-as-chip:hover { border-color: #94a3b8; }
      .pesu-as-chip-active {
        background: #0f4c81;
        border-color: #0f4c81;
        color: #ffffff;
      }
      .pesu-as-chip-draft { border-color: #f59e0b; color: #92400e; background: #fffbeb; }
      .pesu-as-chip-draft.pesu-as-chip-active { background: #d97706; border-color: #d97706; color: #ffffff; }
      .pesu-as-chip-todo { border-color: #fca5a5; color: #991b1b; background: #fef2f2; }
      .pesu-as-chip-todo.pesu-as-chip-active { background: #dc2626; border-color: #dc2626; color: #ffffff; }
      html.pesu-dark-mode .pesu-as-chip {
        background: #191a1c;
        border-color: #34363b;
        color: #d1d5db;
      }
      html.pesu-dark-mode .pesu-as-chip-active {
        background: #2563eb;
        border-color: #2563eb;
        color: #ffffff;
      }
      html.pesu-dark-mode .pesu-as-chip-draft { background: #33270d; border-color: #b45309; color: #fcd34d; }
      html.pesu-dark-mode .pesu-as-chip-todo { background: #3f1519; border-color: #991b1b; color: #fca5a5; }
      .pesu-as-btn {
        appearance: none;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #1e293b;
        padding: 4px 10px;
        border-radius: 5px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      .pesu-as-btn:disabled { opacity: 0.55; cursor: default; }
      html.pesu-dark-mode .pesu-as-btn {
        background: #2a2c31;
        border-color: #3d4047;
        color: #e7e6e1;
      }
      .pesu-as-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid transparent;
        white-space: nowrap;
      }
      .pesu-as-b-submitted { background: #dcfce7; color: #166534; border-color: #86efac; }
      .pesu-as-b-draft { background: #fef3c7; color: #92400e; border-color: #fcd34d; }
      .pesu-as-b-todo { background: #fee2e2; color: #991b1b; border-color: #fca5a5; }
      .pesu-as-b-missed { background: #f1f5f9; color: #475569; border-color: #cbd5e1; }
      .pesu-as-b-resubmit { background: #dbeafe; color: #1e40af; border-color: #93c5fd; }
      .pesu-as-b-empty { background: #ffedd5; color: #9a3412; border-color: #fdba74; }
      html.pesu-dark-mode .pesu-as-b-submitted { background: #143622; color: #86efac; border-color: #22543d; }
      html.pesu-dark-mode .pesu-as-b-draft { background: #33270d; color: #fcd34d; border-color: #78350f; }
      html.pesu-dark-mode .pesu-as-b-todo { background: #3f1519; color: #fca5a5; border-color: #7f1d1d; }
      html.pesu-dark-mode .pesu-as-b-missed { background: #26282e; color: #9ca3af; border-color: #374151; }
      html.pesu-dark-mode .pesu-as-b-resubmit { background: #172554; color: #93c5fd; border-color: #1e3a8a; }
      html.pesu-dark-mode .pesu-as-b-empty { background: #431407; color: #fdba74; border-color: #9a3412; }
      .pesu-as-sub {
        margin-top: 3px;
        font-size: 11px;
        color: #64748b;
        max-width: 220px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      html.pesu-dark-mode .pesu-as-sub { color: #9a9c9e; }
      .pesu-as-due { color: #b45309; font-weight: 600; }
      html.pesu-dark-mode .pesu-as-due { color: #fbbf24; }
      .pesu-as-detail-box {
        padding: 10px 14px;
        background: #f8fafc;
        border-top: 1px solid #e2e8f0;
        font-size: 12px;
        line-height: 1.5;
        color: #1e293b;
      }
      html.pesu-dark-mode .pesu-as-detail-box {
        background: #1b1c20;
        border-top-color: #34363b;
        color: #e7e6e1;
      }
      #${MODAL_BANNER_ID} {
        margin: 0 0 12px;
        padding: 9px 12px;
        border-radius: 5px;
        font-size: 12.5px;
        font-weight: 600;
        border: 1px solid #cbd5e1;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ───────────── fetching ───────────── */

  async function fetchAssignmentDetail(meta) {
    const url = new URL("/Academy/s/studentProfileAdmin", location.origin);
    url.searchParams.set("controllerMode", "6591");
    url.searchParams.set("actionType", "3");
    url.searchParams.set("id", meta.id);
    url.searchParams.set("assignmentStatus", meta.assignmentStatus);
    url.searchParams.set("evaluateStatus", meta.evaluateStatus);
    url.searchParams.set("statusForPending", meta.statusForPending);
    url.searchParams.set("statusForClose", meta.statusForClose);
    url.searchParams.set(
      "submittedStatus",
      meta.submittedStatus == null ? "null" : String(meta.submittedStatus)
    );
    url.searchParams.set("selectedData", "selectedData");

    const res = await fetch(url.toString(), { credentials: "same-origin" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const parsed = parseAssignmentDetailHtml(html, meta.submittedStatus);
    if (parsed.error === "SESSION_EXPIRED") {
      state.sessionStopped = true;
      return null;
    }
    if (parsed.error) return null;
    state.cache[meta.id] = parsed;
    scheduleSaveCache();
    return parsed;
  }

  async function drainDetailQueue() {
    if (state.drainActive) return;
    state.drainActive = true;
    try {
      const concurrency = 2;
      const worker = async () => {
        while (state.pendingQueue.length && !state.sessionStopped) {
          const job = state.pendingQueue.shift();
          if (!job) break;
          const id = job.meta.id;
          state.queuedIds.delete(id);
          state.inFlight.add(id);
          let ok = false;
          try {
            const parsed = await fetchAssignmentDetail(job.meta);
            ok = Boolean(parsed);
          } catch {
            ok = false;
          } finally {
            state.inFlight.delete(id);
            if (!ok && !state.sessionStopped) {
              state.failedUntil[id] = Date.now() + FAILED_COOLDOWN_MS;
            }
          }
          renderCurrentTable({ enqueue: false });
          if (state.pendingQueue.length) {
            await new Promise((r) => setTimeout(r, 90));
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(concurrency, state.pendingQueue.length || 1) }, worker)
      );
    } finally {
      state.drainActive = false;
      state.queuedIds.clear();
      renderCurrentTable({ enqueue: false });
    }
  }

  function queueDetailFetches(jobs, { force = false } = {}) {
    if (state.sessionStopped || !jobs.length) return;
    const now = Date.now();
    let added = false;
    for (const job of jobs) {
      const id = job.meta.id;
      if (state.inFlight.has(id) || state.queuedIds.has(id)) continue;
      if (!force) {
        if ((state.failedUntil[id] || 0) > now) continue;
        if (isCacheFresh(state.cache[id], job.meta, job.windowStatus)) continue;
      } else {
        delete state.failedUntil[id];
      }
      state.queuedIds.add(id);
      state.pendingQueue.push(job);
      added = true;
    }
    if (added && !state.drainActive) {
      drainDetailQueue();
    }
  }

  /* ───────────── badge & row UI ───────────── */

  function badgeViewForRow(meta, detail, windowStatus, endDateStr) {
    const isClosed = /closed/i.test(cleanText(windowStatus));
    const isChecking = state.inFlight.has(meta.id) || state.queuedIds.has(meta.id);
    // The row only carries the submittedStatus PESU rendered when the page
    // loaded, so it lags behind a draft saved seconds ago — requiring the two
    // to match threw that draft away and re-labelled it "Not Done". The detail
    // page is fetched per assignment and sees the draft, so trust it unless the
    // row is the one that is ahead (row says submitted, detail still empty).
    const rowClaimsWork = meta.submittedStatus === 1 || meta.submittedStatus === 2;
    const detailIsBehind = Boolean(detail && rowClaimsWork && detail.kind === "not_done");
    const effective =
      detail && !detailIsBehind
        ? detail
        : {
            submittedStatus: meta.submittedStatus,
            uploadedFiles: [],
            answerText: "",
            commentText: "",
            uploadedStudFileId: "",
            answerId: 0,
            kind: meta.submittedStatus === 1 ? "submitted" : meta.submittedStatus === 2 ? "resubmit" : "not_done",
            pendingCheck: true,
          };

    const files = effective.uploadedFiles || [];
    let summary = "";
    if (files.length === 1) summary = files[0];
    else if (files.length > 1) summary = `${files[0]} (+${files.length - 1})`;
    else if (effective.answerText) summary = `Written: "${effective.answerText}"`;
    else if (effective.commentText) summary = `Comment: "${effective.commentText}"`;
    else if (effective.uploadedStudFileId || effective.deleteLinkSeen) summary = "Uploaded file detected";

    const dueHint = formatDueHint(endDateStr, windowStatus);

    if (effective.kind === "submitted") {
      return {
        filterBucket: "submitted",
        cls: "pesu-as-badge pesu-as-b-submitted",
        label: effective.pendingCheck && isChecking ? "Submitted (verifying...)" : "Submitted",
        sub: summary || (effective.pendingCheck ? "Checking attached file..." : "Confirmed"),
        dueHint: "",
      };
    }
    if (effective.kind === "empty_submitted") {
      return {
        filterBucket: "empty",
        cls: "pesu-as-badge pesu-as-b-empty",
        label: "Submitted (Empty!)",
        sub: "No file or answer found",
        dueHint: "",
      };
    }
    if (effective.kind === "draft") {
      return {
        filterBucket: "draft",
        cls: "pesu-as-badge pesu-as-b-draft",
        label: "Saved Draft - Click Submit!",
        sub: summary || "Saved but NOT submitted",
        dueHint,
      };
    }
    if (effective.kind === "resubmit") {
      return {
        filterBucket: "draft",
        cls: "pesu-as-badge pesu-as-b-resubmit",
        label: "Re-submit Open",
        sub: summary || "Ready to submit again",
        dueHint,
      };
    }
    return {
      filterBucket: "not_done",
      cls: isChecking ? "pesu-as-badge pesu-as-b-missed" : isClosed ? "pesu-as-badge pesu-as-b-missed" : "pesu-as-badge pesu-as-b-todo",
      label: isChecking ? "Checking..." : isClosed ? "Not Submitted" : "Not Done",
      sub: isChecking
        ? "Checking saved draft / submission..."
        : isClosed
        ? "Closed with no submission"
        : "Nothing saved yet",
      dueHint,
    };
  }

  function buildDetailRow(detail, colSpan, meta) {
    const tr = document.createElement("tr");
    tr.setAttribute(DETAIL_ATTR, meta.id);
    const td = document.createElement("td");
    td.colSpan = colSpan;
    td.style.padding = "0";

    const box = el("div", "pesu-as-detail-box");
    const parts = [];
    if (detail?.uploadedFiles?.length) {
      parts.push(`Uploaded files (${detail.uploadedFiles.length}): ${detail.uploadedFiles.join(", ")}`);
    } else if (detail?.uploadedStudFileId) {
      parts.push(`Uploaded file ID: ${detail.uploadedStudFileId}`);
    } else if (detail?.deleteLinkSeen) {
      parts.push("Uploaded files: attached (filename not listed by PESU)");
    } else {
      parts.push("Uploaded files: None");
    }
    parts.push(`Written answer: ${detail?.answerText ? `"${detail.answerText}"` : "None"}`);
    if (detail?.commentText) parts.push(`Comments: "${detail.commentText}"`);
    if (detail?.timestamp) parts.push(`Last saved/submitted: ${detail.timestamp}`);

    parts.forEach((line, idx) => {
      if (idx > 0) box.appendChild(document.createElement("br"));
      box.appendChild(document.createTextNode(line));
    });
    td.appendChild(box);
    tr.appendChild(td);
    return tr;
  }

  function findAssignmentTable() {
    return document.getElementById("studntAsignmntId");
  }

  function colIndices(headerRow) {
    const cells = Array.from(headerRow.cells).filter((c) => !c.hasAttribute(COL_ATTR));
    const find = (re) => cells.findIndex((c) => re.test(cleanText(c.textContent)));
    return {
      endIdx: find(/end\s*date|due/i),
      statusIdx: find(/^status$/i),
      actionIdx: find(/^action$/i),
    };
  }

  function renderFilterBar(table, counts, jobs) {
    const host = table.closest(".table-responsive") || table;
    const parent = host.parentElement;
    if (!parent) return;

    let bar = document.getElementById(BAR_ID);
    if (!bar) {
      bar = el("div");
      bar.id = BAR_ID;
      parent.insertBefore(bar, host);
    }
    bar.replaceChildren();

    const chips = el("div", "pesu-as-chips");
    const defs = [
      { key: "all", label: `All (${counts.total})`, extraCls: "" },
      { key: "draft", label: `Saved Draft (${counts.draft})`, extraCls: " pesu-as-chip-draft" },
      { key: "not_done", label: `Not Done (${counts.not_done})`, extraCls: " pesu-as-chip-todo" },
      { key: "submitted", label: `Submitted (${counts.submitted})`, extraCls: "" },
    ];
    if (counts.empty > 0) {
      defs.push({ key: "empty", label: `Empty! (${counts.empty})`, extraCls: " pesu-as-chip-draft" });
    }

    for (const def of defs) {
      const active = state.filter === def.key;
      const btn = el(
        "button",
        `pesu-as-chip${def.extraCls}${active ? " pesu-as-chip-active" : ""}`,
        def.label
      );
      btn.type = "button";
      btn.addEventListener("click", () => {
        state.filter = def.key;
        renderCurrentTable({ enqueue: false });
      });
      chips.appendChild(btn);
    }
    if (state.sessionStopped) {
      const warn = el("div", "pesu-as-chip pesu-as-chip-todo", "PESU session expired - Re-check resumes");
      warn.title =
        "PESU answered a status check with a login page, so checks stopped. Click Re-check to resume.";
      chips.appendChild(warn);
    }
    bar.appendChild(chips);

    const right = el("div", "pesu-as-chips");
    const busyCount = state.inFlight.size + state.queuedIds.size;
    const refreshBtn = el(
      "button",
      "pesu-as-btn",
      busyCount > 0 ? `Checking (${busyCount})...` : "Re-check"
    );
    refreshBtn.type = "button";
    refreshBtn.disabled = busyCount > 0;
    refreshBtn.title = "Re-check uploaded files and drafts from PESU Academy";
    refreshBtn.addEventListener("click", () => {
      state.sessionStopped = false;
      jobs.forEach((j) => {
        delete state.cache[j.meta.id];
        delete state.failedUntil[j.meta.id];
      });
      queueDetailFetches(jobs, { force: true });
      renderCurrentTable({ enqueue: false });
    });
    right.appendChild(refreshBtn);
    bar.appendChild(right);
  }

  let rendering = false;
  function renderCurrentTable({ enqueue = true } = {}) {
    if (rendering) return;
    const table = findAssignmentTable();
    if (!table) return;

    rendering = true;
    runWithoutObserver(() => {
      try {
        ensureStyles();
        const headerRow = (table.tHead && table.tHead.rows[0]) || table.rows[0];
        if (!headerRow) return;
        const idx = colIndices(headerRow);

        let colHeader = Array.from(headerRow.cells).find((c) => c.hasAttribute(COL_ATTR));
        if (!colHeader) {
          const rawHeaders = Array.from(headerRow.cells).filter((c) => !c.hasAttribute(COL_ATTR));
          colHeader = document.createElement("th");
          colHeader.setAttribute(COL_ATTR, "1");
          colHeader.textContent = "My Status";
          colHeader.style.whiteSpace = "nowrap";
          const insertRef =
            idx.statusIdx >= 0 && rawHeaders[idx.statusIdx]
              ? rawHeaders[idx.statusIdx].nextElementSibling
              : idx.actionIdx >= 0 && rawHeaders[idx.actionIdx]
              ? rawHeaders[idx.actionIdx]
              : null;
          headerRow.insertBefore(colHeader, insertRef);
        }

        // Remove stale expanded detail rows before re-rendering
        table.querySelectorAll(`tr[${DETAIL_ATTR}]`).forEach((n) => n.remove());

        const tbody = table.tBodies[0] || table;
        const bodyRows = Array.from(tbody.rows).filter((r) => r !== headerRow && !r.hasAttribute(DETAIL_ATTR));

        const counts = { total: 0, draft: 0, not_done: 0, submitted: 0, empty: 0 };
        const entries = [];
        const jobs = [];

        for (const row of bodyRows) {
          const btn = row.querySelector('[onclick*="takeAssignment"]');
          const meta = btn ? parseTakeAssignmentArgs(btn.getAttribute("onclick")) : null;
          if (!meta) continue;
          const rawCells = Array.from(row.cells).filter((c) => !c.hasAttribute(COL_ATTR));
          const windowStatus =
            idx.statusIdx >= 0 && rawCells[idx.statusIdx]
              ? cleanText(rawCells[idx.statusIdx].textContent)
              : "";
          const endDateStr =
            idx.endIdx >= 0 && rawCells[idx.endIdx]
              ? cleanText(rawCells[idx.endIdx].textContent)
              : "";
          entries.push({ row, meta, rawCells, windowStatus, endDateStr });
          jobs.push({ meta, windowStatus });
        }

        if (enqueue && jobs.length) {
          queueDetailFetches(jobs);
        }

        for (const { row, meta, rawCells, windowStatus, endDateStr } of entries) {
          counts.total++;
          const detail = state.cache[meta.id] || null;
          const view = badgeViewForRow(meta, detail, windowStatus, endDateStr);
          counts[view.filterBucket] = (counts[view.filterBucket] || 0) + 1;

          let cell = Array.from(row.cells).find((c) => c.hasAttribute(COL_ATTR));
          if (!cell) {
            cell = document.createElement("td");
            cell.setAttribute(COL_ATTR, "1");
            const refCell =
              idx.statusIdx >= 0 && rawCells[idx.statusIdx]
                ? rawCells[idx.statusIdx].nextElementSibling
                : idx.actionIdx >= 0 && rawCells[idx.actionIdx]
                ? rawCells[idx.actionIdx]
                : null;
            row.insertBefore(cell, refCell);
          }
          cell.replaceChildren();

          const badge = el("button", view.cls, view.label);
          badge.type = "button";
          badge.title = "Click to view uploaded files, written answer, and save time";
          badge.addEventListener("click", async (e) => {
            e.stopPropagation();
            if (state.expandedId === meta.id) {
              state.expandedId = null;
              renderCurrentTable({ enqueue: false });
              return;
            }
            state.expandedId = meta.id;
            if (!state.cache[meta.id] && !state.inFlight.has(meta.id)) {
              state.inFlight.add(meta.id);
              renderCurrentTable({ enqueue: false });
              try {
                await fetchAssignmentDetail(meta);
              } finally {
                state.inFlight.delete(meta.id);
              }
            }
            renderCurrentTable({ enqueue: false });
          });
          cell.appendChild(badge);

          const sub = el("div", "pesu-as-sub", view.sub);
          sub.title = view.sub;
          cell.appendChild(sub);

          if (view.dueHint) {
            cell.appendChild(el("div", "pesu-as-sub pesu-as-due", view.dueHint));
          }

          const showRow = state.filter === "all" || state.filter === view.filterBucket;
          row.style.display = showRow ? "" : "none";

          if (showRow && state.expandedId === meta.id) {
            const detailTr = buildDetailRow(state.cache[meta.id], headerRow.cells.length, meta);
            row.insertAdjacentElement("afterend", detailTr);
          }
        }

        if (counts.total > 0) {
          renderFilterBar(table, counts, jobs);
        }
      } finally {
        rendering = false;
      }
    });
  }

  /* ───────────── modal banner & save/submit refresh ───────────── */

  let lastOpenedAssignId = "";

  function enhanceOpenModal() {
    const idInput = document.querySelector(".modal #assignmentId, .modal-dialog #assignmentId");
    if (!idInput || !idInput.value) {
      if (lastOpenedAssignId) {
        const closedId = lastOpenedAssignId;
        lastOpenedAssignId = "";
        delete state.cache[closedId];
        delete state.failedUntil[closedId];
        renderCurrentTable();
      }
      return;
    }

    const activeId = cleanText(idInput.value);
    lastOpenedAssignId = activeId;

    const modalBody = idInput.closest(".modal-body") || document.querySelector(".modal.in .modal-body, .modal .modal-body");
    if (!modalBody) return;

    const modalRoot = idInput.closest(".modal-content") || idInput.closest(".modal") || modalBody.parentElement;
    if (modalRoot && !modalRoot.dataset.pesuAssignHook) {
      modalRoot.dataset.pesuAssignHook = "1";
      // The modal element is reused for every assignment on the page, so the id
      // has to be read when the event happens: the captured id made only the
      // first assignment ever opened refresh, and every later one kept the
      // "Not Done" it had before the upload.
      const currentAssignId = () => {
        const input = document.querySelector(".modal #assignmentId, .modal-dialog #assignmentId");
        const id = input ? cleanText(input.value) : "";
        return id || lastOpenedAssignId;
      };
      const invalidate = () => {
        const id = currentAssignId();
        if (!id) return;
        delete state.cache[id];
        delete state.failedUntil[id];
        state.sessionStopped = false;
        renderCurrentTable();
      };
      modalRoot.addEventListener(
        "click",
        (e) => {
          const btn = e.target && e.target.closest ? e.target.closest("button") : null;
          if (!btn) return;
          const lbl = cleanText(btn.textContent);
          // Real buttons read "Save", "Save Draft", "Submit Assignment"… match
          // the leading word, or a save never invalidates the cached status and
          // the row keeps showing what it showed before the upload.
          if (/^(save|submit|ok|yes)\b/i.test(lbl)) setTimeout(invalidate, 1200);
        },
        true
      );
      // Choosing a file already changes what PESU reports for this row, so
      // re-check right away instead of waiting for the cache to age out.
      modalRoot.addEventListener(
        "change",
        (e) => {
          const t = e.target;
          if (t && t.type === "file" && t.files && t.files.length) invalidate();
        },
        true
      );
    }

    if (document.getElementById(MODAL_BANNER_ID)) return;

    const info = parseAssignmentDetailHtml(modalRoot ? modalRoot.innerHTML : modalBody.innerHTML, null);
    if (!info || info.error) return;
    state.cache[activeId] = info;
    scheduleSaveCache();

    let bg = "#fef2f2";
    let border = "#fca5a5";
    let fg = "#991b1b";
    let msg = "Not submitted yet - attach your file or answer below, then click Submit.";
    if (info.kind === "submitted") {
      bg = "#dcfce7";
      border = "#86efac";
      fg = "#166534";
      const what = info.uploadedFiles.length
        ? info.uploadedFiles.join(", ")
        : info.answerText
        ? "written answer saved"
        : "saved response";
      msg = `Submitted (${what})${info.timestamp ? ` on ${info.timestamp}` : ""}.`;
    } else if (info.kind === "empty_submitted") {
      bg = "#ffedd5";
      border = "#fdba74";
      fg = "#9a3412";
      msg = "Marked Submitted, but no uploaded file or answer text was detected.";
    } else if (info.kind === "draft") {
      bg = "#fef3c7";
      border = "#fcd34d";
      fg = "#92400e";
      const what = info.uploadedFiles.length
        ? info.uploadedFiles.join(", ")
        : info.answerText
        ? "written text"
        : "saved draft";
      msg = `Saved Draft (${what}) - NOT submitted yet. Remember to click Submit before the deadline!`;
    } else if (info.kind === "resubmit") {
      bg = "#dbeafe";
      border = "#93c5fd";
      fg = "#1e40af";
      msg = "Re-submission enabled - update your file/answer and click Submit.";
    }

    const banner = el("div", "", msg);
    banner.id = MODAL_BANNER_ID;
    banner.style.background = bg;
    banner.style.borderColor = border;
    banner.style.color = fg;
    modalBody.insertBefore(banner, modalBody.firstChild);
  }

  /* ───────────── observer & lifecycle ───────────── */

  let queued = 0;
  let observerActive = false;

  const mo = new MutationObserver((mutations) => {
    const external = mutations.some((m) => {
      const t = m.target && m.target.nodeType === 1 ? m.target : m.target?.parentElement;
      if (!t) return true;
      if (t.closest && t.closest(`#${BAR_ID}`)) return false;
      if (t.closest && t.closest(`#${MODAL_BANNER_ID}`)) return false;
      if (t.closest && t.closest(`tr[${DETAIL_ATTR}]`)) return false;
      return true;
    });
    if (external) scheduleCheck();
  });

  function startObserver() {
    if (observerActive) return;
    mo.observe(document.documentElement, { childList: true, subtree: true });
    observerActive = true;
  }

  function runWithoutObserver(fn) {
    if (observerActive) {
      mo.disconnect();
      observerActive = false;
    }
    try {
      fn();
    } finally {
      startObserver();
    }
  }

  async function checkPage() {
    queued = 0;
    await loadCache();
    renderCurrentTable();
    enhanceOpenModal();
  }

  function scheduleCheck() {
    if (queued) return;
    queued = setTimeout(checkPage, 220);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scheduleCheck, { once: true });
  } else {
    scheduleCheck();
  }

  startObserver();
})();
