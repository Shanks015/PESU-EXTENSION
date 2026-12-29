// Extra helpers for PESU Academy:
//   1. PYQ search: on the MyCourses page, list each course and fetch all its
//      question papers from the PESU library Koha OPAC, keyed by course code
//      (the library files QPs under the subject part of the code, so
//      UE20CS301 is searched as CS301 — same trick as PESU-MAX).
//   2. Desktop notifications when a course page gains new slides/assignments.
(function () {
  "use strict";

  if (window.__pesuExtraFeatures) return;
  window.__pesuExtraFeatures = true;

  const SEEN_KEY = "pesuSeenItems";
  const PYQ_BASE = "http://14.143.33.149/Search.aspx";
  const LIBRARY_ORIGIN = "http://14.143.33.149";

  /* ───────────── course/subject detection (MyCourses page) ───────────── */

  // PESU renders courses as rows: <tr id="rowWiseCourseContent_..."> with
  // cells: [Course Code, Course Title, Course Type, Status, Action].
  // If PESU omits or renames rowWiseCourseContent_, fall back to tables whose
  // headers match Course Code + Course Title/Name (excluding attendance/marks/assignments).
  const NON_COURSE_TABLE_RE =
    /attended|conducted|percentage|75%\s*plan|due\s*date|submission|my\s*status|max\s*marks|sgpa|cgpa|grade\b/i;

  function isCourseTable(table) {
    if (!table || table.closest("#studentAttendanceSemester, #studntAsignmntId")) return false;
    if (table.querySelector("[data-pesu-plan], [data-pesu-daily], [data-pesu-assign-col]")) return false;
    const headerRow = (table.tHead && table.tHead.rows[0]) || table.rows[0];
    if (!headerRow) return false;
    const headers = Array.from(headerRow.cells).map((c) =>
      String(c.textContent || "").replace(/\s+/g, " ").trim().toLowerCase()
    );
    const joined = headers.join(" | ");
    if (!joined || NON_COURSE_TABLE_RE.test(joined)) return false;
    const hasCodeCol = headers.some((h) => /(course|subject)\s*code|^code$/.test(h));
    const hasTitleCol = headers.some((h) => /(course|subject)\s*(name|title)|^title$|^subject$/.test(h));
    if (hasCodeCol && hasTitleCol) return true;
    const bodyRows = Array.from(table.tBodies?.[0]?.rows || table.rows).filter((r) => r !== headerRow);
    return bodyRows.some((r) => {
      const oc = r.getAttribute("onclick") || "";
      const hasCourseClick = /course|handleclass/i.test(oc) || Boolean(r.querySelector('[onclick*="course"], [onclick*="handleclass"]'));
      return hasCourseClick && Boolean(courseCode(r));
    });
  }

  function courseRows() {
    const direct = Array.from(document.querySelectorAll('tr[id^="rowWiseCourseContent_"]'));
    if (direct.length > 0) return direct;

    const fallback = [];
    for (const table of document.querySelectorAll("table")) {
      if (table.parentElement && table.parentElement.closest("table")) continue;
      if (!isCourseTable(table)) continue;
      const headerRow = (table.tHead && table.tHead.rows[0]) || table.rows[0];
      const rows = Array.from(table.tBodies?.[0]?.rows || table.rows);
      for (const row of rows) {
        if (row === headerRow) continue;
        if (row.cells.length >= 2 && (courseCode(row) || courseTitle(row))) {
          fallback.push(row);
        }
      }
    }
    return fallback;
  }

  // Course code shapes seen on MyCourses: UE20CS301, UE24CS251A,
  // UQ26CA641A, CS301. Used to recognise the code cell *and* to tell a
  // typed course code apart from a typed title.
  const COURSE_CODE_SHAPE = /^[A-Z]{1,4}\d{2}[A-Z0-9]+$/i;

  function courseCells(row) {
    return Array.from(row.querySelectorAll("td")).map((td) =>
      String(td.textContent || "").replace(/\s+/g, " ").trim()
    );
  }

  function courseCode(row) {
    // scan every cell: some layouts put a serial/status cell first
    for (const cell of courseCells(row)) {
      const first = cell.split(/\s/)[0] || "";
      if (COURSE_CODE_SHAPE.test(first)) return first.toUpperCase();
    }
    return "";
  }

  function courseTitle(row) {
    const cells = courseCells(row);
    const codeAt = cells.findIndex((c) =>
      COURSE_CODE_SHAPE.test(c.split(/\s/)[0] || "")
    );
    // standard layout is [code, title, type, status, action]
    if (codeAt >= 0 && cells[codeAt + 1]) return cells[codeAt + 1];
    // no code cell: first non-trivial cell is the title
    return cells.find((c) => c && !/^\d+$/.test(c)) || "";
  }

  function detectCourses() {
    const byKey = new Map();
    courseRows().forEach((row) => {
      const code = courseCode(row);
      const title = courseTitle(row);
      if (!code && !title) return;
      const key = code || title;
      if (!byKey.has(key)) byKey.set(key, { code, title });
    });
    return Array.from(byKey.values());
  }

  /* ── course code → library subject key (PESU-MAX) ────── */

  const SCHEME_PATTERN = /^(?:[A-Z]{1,3})?\d{2}(?=[A-Z])/;

  function subjectKeyFromCourseCode(courseCode) {
    const code = String(courseCode || "").trim().toUpperCase();
    const subjectKey = code.replace(SCHEME_PATTERN, "");
    return subjectKey.length >= 4 ? subjectKey : code;
  }

  function searchKeysForCode(courseCode) {
    const code = String(courseCode || "").trim().toUpperCase();
    if (!code) return [];
    const keys = [];
    const add = (k) => {
      const v = String(k || "").trim().toUpperCase();
      if (v.length >= 4 && keys.indexOf(v) === -1) keys.push(v);
    };
    const subjectKey = subjectKeyFromCourseCode(code);
    add(subjectKey);
    add(subjectKey.replace(/[A-Z]+$/, ""));
    add((subjectKey.match(/^[A-Z]{2,4}\d{3}/) || [""])[0]);
    return keys;
  }

  // Resolves { rows, error }. A failed search must never masquerade as an
  // empty one — otherwise a library outage renders as "no papers exist".
  function searchLibrary(query, subjectName) {
    return new Promise((resolve) => {
      if (!chrome.runtime?.id) {
        resolve({ rows: [], error: "Extension was reloaded. Refresh this page and try again." });
        return;
      }
      let settled = false;
      const done = (rows, error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ rows, error: error || "" });
      };
      const timer = setTimeout(() => done([], "The library did not answer in time."), 35000);
      try {
        chrome.runtime.sendMessage(
          { action: "searchLibraryPyqs", query, year: "", subjectName: subjectName || "" },
          (res) => {
            if (chrome.runtime?.lastError) {
              done([], chrome.runtime.lastError.message || "Lost the connection to the extension.");
              return;
            }
            if (!res) {
              done([], "The extension background did not respond.");
              return;
            }
            if (!res.ok) {
              done([], res.error || "The library search failed.");
              return;
            }
            const data = res.data || {};
            const mapped = (data.results || []).map((r) => ({
              title: r.title,
              year: r.year || 0,
              // A record can carry the library's relative path without the
              // absolute URL; rebuild it so the row keeps a working link.
              href:
                r.downloadUrl ||
                (r.downloadPath
                  ? `${LIBRARY_ORIGIN}/${String(r.downloadPath).replace(/^\/+/, "")}`
                  : ""),
            }));
            done(mapped, "");
          }
        );
      } catch (err) {
        done([], (err && err.message) || String(err));
      }
    });
  }

  function mergePyqResults(lists) {
    const seen = new Set();
    const merged = [];
    lists.forEach((items) => {
      (items || []).forEach((item) => {
        const key = (item.href || item.title || "").toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        merged.push(item);
      });
    });
    merged.sort((a, b) => (b.year || 0) - (a.year || 0));
    return merged;
  }

  async function runPyqSearch(course, onDone) {
    const code = String(course.code || "").trim().toUpperCase();
    const title = String(course.title || "").trim();
    const keys = searchKeysForCode(code);
    const primaryCode = keys[0] || code;

    try {
      // Run ONE primary code query first (fast path, preserves normal speed).
      // subjectName enforces AND matching so wrong subjects reusing the same code
      // (e.g. UQ26CA641A Data Science vs old Operating Systems) are filtered out.
      if (primaryCode && title) {
        const codeRes = await searchLibrary(primaryCode, title);
        if (codeRes.error) {
          onDone([], PYQ_BASE, primaryCode, false, codeRes.error);
          return;
        }
        if (codeRes.rows.length > 0) {
          onDone(codeRes.rows, PYQ_BASE, primaryCode, false);
          return;
        }

        // Only if the primary code had no subject-matching papers (e.g. code was
        // reassigned from another subject or has older codes), search by title
        // or the stripped key.
        const titleRes = await searchLibrary(title, title);
        if (titleRes.error) {
          onDone([], PYQ_BASE, title, false, titleRes.error);
          return;
        }
        if (titleRes.rows.length > 0) {
          onDone(mergePyqResults([titleRes.rows]), PYQ_BASE, title, true);
          return;
        }

        const altKey = keys[1];
        if (altKey && altKey !== primaryCode) {
          const altRes = await searchLibrary(altKey, title);
          if (altRes.error) {
            onDone([], PYQ_BASE, altKey, false, altRes.error);
            return;
          }
          if (altRes.rows.length > 0) {
            onDone(altRes.rows, PYQ_BASE, altKey, false);
            return;
          }
        }

        onDone([], PYQ_BASE, primaryCode, false);
        return;
      }

      const queries = [];
      keys.forEach((k) => queries.push(k));
      if (code && queries.indexOf(code) === -1) queries.push(code);
      if (title) queries.push(title);
      if (queries.length === 0) {
        onDone([], PYQ_BASE, "", false);
        return;
      }

      for (let i = 0; i < queries.length; i++) {
        const query = queries[i];
        const res = await searchLibrary(query, title);
        if (res.error) {
          onDone([], PYQ_BASE, query, false, res.error);
          return;
        }
        if (res.rows.length > 0) {
          onDone(res.rows, PYQ_BASE, query, false);
          return;
        }
      }
      onDone([], PYQ_BASE, queries[0], false);
    } catch (err) {
      onDone([], PYQ_BASE, primaryCode || title, false, (err && err.message) || String(err));
    }
  }

  /* ───────────── QP view / download ───────────── */

  function setBtn(btn, text, pending) {
    btn.textContent = text;
    btn.disabled = Boolean(pending);
    btn.style.opacity = pending ? "0.7" : "1";
  }

  // Every path to a paper (title link, Open, ctrl/middle-click) must go through
  // the extension viewer: raw http:// links get upgraded to https:// by modern
  // browsers and land on an error page, which is the whole reason pyqViewer
  // exists. Falls back to the raw URL only when the extension is unavailable.
  function pyqViewerUrl(target, title) {
    if (!target) return "";
    if (!chrome.runtime?.id) return target;
    try {
      return chrome.runtime.getURL(
        `pyqViewer.html?url=${encodeURIComponent(target)}&title=${encodeURIComponent(title || "")}`
      );
    } catch {
      return target;
    }
  }

  function viewQp(result, btn) {
    setBtn(btn, "…", true);
    const target = result.href || "";
    if (!target) {
      setBtn(btn, "Open", false);
      return;
    }
    const done = () => setBtn(btn, "Open", false);
    if (!chrome.runtime?.id) {
      window.open(target, "_blank");
      done();
      return;
    }
    chrome.runtime.sendMessage(
      { action: "OPEN_TAB", url: pyqViewerUrl(target, result.title) || target, fallbackUrl: target },
      (res) => {
        if (!res || !res.ok) window.open(target, "_blank");
        done();
      }
    );
  }

  function downloadQp(result, btn, status) {
    const setStatus = (text, isError) => {
      if (!status) return;
      status.textContent = text || "";
      status.classList.toggle("pqp-status--err", Boolean(isError));
    };
    setBtn(btn, "…", true);
    setStatus("Saving…", false);
    const url = result.href || "";
    if (!url) {
      setBtn(btn, "Save", false);
      setStatus("No PDF link for this record.", true);
      return;
    }
    if (!chrome.runtime?.id) {
      setBtn(btn, "Save", false);
      setStatus("Extension was reloaded. Refresh this page and try again.", true);
      return;
    }
    btn.title = "";
    try {
      chrome.runtime.sendMessage(
        { action: "downloadLibraryPyq", paper: { downloadUrl: url, title: result.title || "" } },
        (res) => {
          if (chrome.runtime?.lastError || !res || !res.ok) {
            setBtn(btn, "Save", false);
            const err =
              (res && res.error) ||
              (chrome.runtime?.lastError && chrome.runtime.lastError.message) ||
              "Download failed";
            btn.title = err;
            setStatus("Download failed: " + err, true);
            return;
          }
          setBtn(btn, "Saved", false);
          btn.title = "Saved to PESU_QPs";
          setStatus("Saved to PESU_QPs", false);
        }
      );
    } catch (err) {
      setBtn(btn, "Save", false);
      setStatus("Download failed: " + (err.message || String(err)), true);
    }
  }

  /* ───────────── UI panel ───────────── */

  const PANEL_STYLE_ID = "pesu-pyq-style";
  const PANEL_CSS = `
#pesu-pyq-panel{position:fixed;right:20px;bottom:20px;width:392px;max-width:calc(100vw - 32px);max-height:min(600px,72vh);display:flex;flex-direction:column;background:#212226;color:#e7e6e1;border:1px solid #34363b;border-radius:10px;box-shadow:0 26px 60px -30px rgba(0,0,0,.95);font:13px/1.5 "Segoe UI",-apple-system,BlinkMacSystemFont,Roboto,"Helvetica Neue",Arial,sans-serif;z-index:2147483647;overflow:hidden;animation:pqp-rise .18s ease-out;-webkit-font-smoothing:antialiased}
#pesu-pyq-panel *{box-sizing:border-box}
@keyframes pqp-rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes pqp-shimmer{from{background-position:100% 0}to{background-position:-100% 0}}
@media (prefers-reduced-motion:reduce){#pesu-pyq-panel{animation:none}.pqp-skeleton{animation:none}}
.pqp-head{display:flex;align-items:flex-start;gap:10px;padding:13px 14px 12px;border-bottom:1px solid #34363b;background:#212226}
.pqp-head-main{flex:1;min-width:0}
.pqp-eyebrow{font-size:10px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#d3a963}
.pqp-title{margin:2px 0 0;font-family:Georgia,"Iowan Old Style","Palatino Linotype","Book Antiqua",serif;font-size:16px;font-weight:400;letter-spacing:.01em;color:#e7e6e1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pqp-sub{margin:2px 0 0;font-size:11.5px;color:#9a9c9e;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pqp-head-actions{display:flex;gap:4px;flex:none}
.pqp-icon{width:28px;height:28px;display:grid;place-items:center;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:#9a9c9e;cursor:pointer;transition:background .12s,color .12s}
.pqp-icon:hover{background:#2a2c31;color:#e7e6e1}
.pqp-icon:focus-visible{outline:2px solid #d3a963;outline-offset:1px}
.pqp-glyph svg{display:block;width:15px;height:15px}
.pqp-body{flex:1;padding:12px 14px 16px;overflow:auto;background:#191a1c}
.pqp-hint{margin:0 0 10px;font-size:12px;color:#9a9c9e}
.pqp-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.pqp-course{display:flex;flex-direction:column;gap:1px;padding:7px 10px;border:1px solid #34363b;border-radius:6px;background:#212226;color:#e7e6e1;font:inherit;text-align:left;cursor:pointer;transition:border-color .12s,background .12s}
.pqp-course:hover{border-color:#6b5733;background:#2a2c31}
.pqp-course:focus-visible{outline:2px solid #d3a963;outline-offset:1px}
.pqp-course b{font-family:"Cascadia Mono",Consolas,"SF Mono",ui-monospace,monospace;font-size:11.5px;font-weight:600;color:#d3a963;letter-spacing:.02em}
.pqp-course span{overflow:hidden;font-size:11px;color:#9a9c9e;white-space:nowrap;text-overflow:ellipsis}
.pqp-search{display:flex;gap:7px;margin-top:12px}
.pqp-input{flex:1;min-width:0;padding:7px 9px;border:1px solid #34363b;border-radius:6px;background:#212226;color:#e7e6e1;font-family:inherit;font-size:12.5px;outline:none}
.pqp-input::placeholder{color:#6f7174}
.pqp-input:focus{border-color:#d3a963;box-shadow:0 0 0 2px rgba(211,169,99,.2)}
.pqp-btn{padding:7px 13px;border:1px solid #6b5733;border-radius:6px;background:transparent;color:#d3a963;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer;transition:background .14s,color .14s}
.pqp-btn:hover{background:rgba(211,169,99,.14);color:#f0d3a2}
.pqp-btn:focus-visible{outline:2px solid #d3a963;outline-offset:1px}
.pqp-count{margin:0 0 4px;font-family:"Cascadia Mono",Consolas,"SF Mono",ui-monospace,monospace;font-size:10.5px;letter-spacing:.03em;color:#9a9c9e}
.pqp-item{display:flex;gap:10px;padding:11px 0;border-bottom:1px solid #2a2c31}
.pqp-item:last-child{padding-bottom:2px;border-bottom:none}
.pqp-file{flex:none;width:27px;height:34px;display:grid;place-items:center;border:1px solid #34363b;border-radius:4px;background:#212226;color:#d3a963;font-family:"Cascadia Mono",Consolas,monospace;font-size:8.5px;font-weight:700;letter-spacing:.04em}
.pqp-file--muted{background:#212226;color:#6f7174}
.pqp-item-main{flex:1;min-width:0}
.pqp-name{display:block;font-size:12.5px;line-height:1.42;color:#e7e6e1;text-decoration:none;cursor:default}
a.pqp-name{cursor:pointer}
a.pqp-name:hover{color:#f0d3a2;text-decoration:underline;text-underline-offset:2px}
.pqp-actions{display:flex;gap:7px;margin-top:6px}
.pqp-mini{display:inline-block;padding:3px 10px;border:1px solid #6b5733;border-radius:6px;background:transparent;color:#d3a963;font-family:inherit;font-size:11px;font-weight:600;line-height:1.45;text-decoration:none;cursor:pointer;transition:background .14s,color .14s}
.pqp-mini:hover{background:rgba(211,169,99,.14);color:#f0d3a2}
.pqp-mini:disabled{opacity:.4;cursor:default}
.pqp-mini:focus-visible{outline:2px solid #d3a963;outline-offset:1px}
.pqp-mini--solid{border-color:#d3a963;background:#d3a963;color:#1b1a17}
.pqp-mini--solid:hover{border-color:#e0b872;background:#e0b872;color:#1b1a17}
.pqp-status{display:block;margin-top:6px;font-size:11px;color:#9a9c9e;line-height:1.3;word-break:break-word}
.pqp-status--err{color:#cf7a6b}
.pqp-note{margin:0 0 9px;padding:7px 9px;border-left:2px solid #d3a963;border-radius:0 4px 4px 0;background:rgba(211,169,99,.1);color:#d8c79f;font-size:11.5px}
.pqp-empty{padding:22px 8px;color:#9a9c9e;font-size:12px;text-align:center}
.pqp-empty b{display:block;margin-bottom:4px;color:#e7e6e1;font-family:Georgia,serif;font-size:14px;font-weight:400}
.pqp-skeleton{height:10px;border-radius:4px;background:linear-gradient(90deg,#26282e 25%,#31333a 37%,#26282e 63%);background-size:400% 100%;animation:pqp-shimmer 1.1s ease-in-out infinite}
.pqp-link{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border:1px solid #6b5733;border-radius:6px;background:#212226;color:#d3a963;font-size:11px;font-weight:600;line-height:1.6;text-decoration:none;cursor:pointer;vertical-align:middle;transition:background .14s,border-color .14s,color .14s}
.pqp-link:hover{border-color:#d3a963;background:#2a2c31;color:#f0d3a2}
.pqp-link:focus-visible{outline:2px solid #d3a963;outline-offset:1px}
`;

  let panel = null;
  let searchSeq = 0;

  function closePanel() {
    searchSeq++;
    if (panel && panel.parentNode) panel.remove();
    panel = null;
  }

  document.addEventListener(
    "mousedown",
    (e) => {
      if (!panel || !document.contains(panel)) return;
      if (panel.contains(e.target)) return;
      if (e.target && e.target.closest && e.target.closest(".pqp-link")) return;
      closePanel();
    },
    true
  );

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && panel && document.contains(panel)) {
      closePanel();
    }
  });

  function ensureStyles() {
    if (document.getElementById(PANEL_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = PANEL_STYLE_ID;
    style.textContent = PANEL_CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function h(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  const GLYPHS = {
    close: '<path d="M5.5 5.5l7 7M12.5 5.5l-7 7"/>',
    back: '<path d="M10.5 4.5L6 9l4.5 4.5"/><path d="M6 9h6.5"/>',
  };

  function glyph(name) {
    const wrap = h("span", "pqp-glyph");
    wrap.innerHTML =
      '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (GLYPHS[name] || "") +
      "</svg>";
    return wrap;
  }

  function iconButton(name, label, onClick) {
    const btn = h("button", "pqp-icon");
    btn.type = "button";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.appendChild(glyph(name));
    btn.addEventListener("click", onClick);
    return btn;
  }

  function ensurePanel() {
    ensureStyles();
    if (panel && document.body.contains(panel)) return panel;
    panel = h("div");
    panel.id = "pesu-pyq-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Question papers");
    (document.body || document.documentElement).appendChild(panel);
    return panel;
  }

  function panelHeader(opts) {
    const head = h("div", "pqp-head");
    const main = h("div", "pqp-head-main");
    main.appendChild(h("div", "pqp-eyebrow", opts.eyebrow));
    main.appendChild(h("div", "pqp-title", opts.title));
    if (opts.subtitle) main.appendChild(h("div", "pqp-sub", opts.subtitle));
    const actions = h("div", "pqp-head-actions");
    if (opts.back) actions.appendChild(iconButton("back", "Back to courses", opts.back));
    actions.appendChild(iconButton("close", "Close", opts.onClose));
    head.appendChild(main);
    head.appendChild(actions);
    return head;
  }

  function renderCourseList(courses, onPick) {
    const p = ensurePanel();
    p.innerHTML = "";
    p.appendChild(
      panelHeader({
        eyebrow: "Question papers",
        title: "Pick a course",
        subtitle: "Searched in the PESU digital library",
        onClose: closePanel,
      })
    );

    const body = h("div", "pqp-body");
    if (!courses || courses.length === 0) {
      const empty = h("div", "pqp-empty");
      empty.appendChild(h("b", null, "No courses here"));
      empty.appendChild(
        document.createTextNode("Open this from MyCourses, or type a course code below.")
      );
      body.appendChild(empty);
    } else {
      body.appendChild(
        h("p", "pqp-hint", "Papers are found by course code, not by title.")
      );
      const grid = h("div", "pqp-grid");
      courses.forEach((c) => {
        const chip = h("button", "pqp-course");
        chip.type = "button";
        chip.title = c.title || c.code;
        chip.appendChild(h("b", null, c.code || c.title));
        if (c.code && c.title) chip.appendChild(h("span", null, c.title));
        chip.addEventListener("click", () => onPick(c));
        grid.appendChild(chip);
      });
      body.appendChild(grid);
    }

    const form = h("form", "pqp-search");
    const input = h("input", "pqp-input");
    input.type = "search";
    input.placeholder = "Course code, e.g. UE20CS301";
    input.setAttribute("aria-label", "Course code");
    const go = h("button", "pqp-btn", "Search");
    go.type = "submit";
    form.appendChild(input);
    form.appendChild(go);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) {
        input.focus();
        return;
      }
      // Handle pure code ("UQ26CA641A"), pure title ("Data Science"), or "UQ26CA641A Data Science".
      const tokens = v.split(/\s+/);
      const firstCode = COURSE_CODE_SHAPE.test(tokens[0] || "") ? tokens[0].toUpperCase() : "";
      const lastCode = !firstCode && tokens.length > 1 && COURSE_CODE_SHAPE.test(tokens[tokens.length - 1] || "")
        ? tokens[tokens.length - 1].toUpperCase()
        : "";
      if (firstCode) {
        onPick({ code: firstCode, title: tokens.slice(1).join(" ").trim() });
      } else if (lastCode) {
        onPick({ code: lastCode, title: tokens.slice(0, -1).join(" ").trim() });
      } else {
        onPick({ code: "", title: v });
      }
    });
    body.appendChild(form);
    p.appendChild(body);
  }

  function resultRow(result) {
    const item = h("div", "pqp-item");
    item.appendChild(h("div", "pqp-file", "PDF"));

    // Both the title and the Open control point at the viewer page, so every
    // click mode — plain, ctrl, middle — opens the viewer instead of the raw
    // http:// link (JS cannot intercept modifier/middle clicks).
    const viewerHref = pyqViewerUrl(result.href, result.title);

    const main = h("div", "pqp-item-main");
    // Only link to a real paper file — never send people to the library site.
    const name = document.createElement(result.href ? "a" : "span");
    name.className = "pqp-name";
    name.textContent = result.title;
    if (result.href) {
      name.href = viewerHref;
      name.target = "_blank";
      name.rel = "noopener";
      name.title = "Open this paper";
    }
    main.appendChild(name);

    const actions = h("div", "pqp-actions");
    const open = h(result.href ? "a" : "button", "pqp-mini pqp-mini--solid", "Open");
    if (result.href) {
      open.href = viewerHref;
      open.target = "_blank";
      open.rel = "noopener";
      open.title = "Open this paper";
      open.addEventListener("click", (e) => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        viewQp(result, open);
      });
    } else {
      open.type = "button";
      open.disabled = true;
      open.title = "No download link in this library record";
    }
    const save = h("button", "pqp-mini", "Save");
    save.type = "button";
    const status = h("span", "pqp-status", "");
    if (!result.href) {
      // Open is disabled and cannot explain itself — state it on the row so
      // the missing link is visible without clicking anything.
      status.textContent = "No download link in this library record";
      status.classList.add("pqp-status--err");
    }
    save.addEventListener("click", () => downloadQp(result, save, status));
    actions.appendChild(open);
    actions.appendChild(save);
    main.appendChild(actions);
    main.appendChild(status);

    item.appendChild(main);
    return item;
  }

  function showResults(course, results, fallbackUrl, query, isFallback, error) {
    const p = ensurePanel();
    p.innerHTML = "";
    p.appendChild(
      panelHeader({
        eyebrow: "Question papers",
        title: course.code || query || "Results",
        subtitle: course.code && course.title ? course.title : "",
        back: () => renderCourseList(detectCourses(), pickCourse),
        onClose: closePanel,
      })
    );

    const body = h("div", "pqp-body");

    if (error) {
      // A failed search is not an empty library — say which one happened and
      // offer a retry instead of claiming the course has no papers.
      const box = h("div", "pqp-empty");
      box.appendChild(h("b", null, "Couldn't reach the library"));
      box.appendChild(document.createTextNode(error));
      body.appendChild(box);
      const retryRow = h("div", "pqp-search");
      const retry = h("button", "pqp-btn", "Retry");
      retry.type = "button";
      retry.addEventListener("click", () => pickCourse(course));
      retryRow.appendChild(retry);
      body.appendChild(retryRow);
      p.appendChild(body);
      return;
    }

    if (isFallback && query) {
      body.appendChild(
        h(
          "p",
          "pqp-note",
          `No exact matches for ${course.code || query} - showing results for “${query}”.`
        )
      );
    }

    if (!results || results.length === 0) {
      const empty = h("div", "pqp-empty");
      empty.appendChild(h("b", null, "No papers found"));
      empty.appendChild(
        document.createTextNode("The library has no question papers for this course code.")
      );
      body.appendChild(empty);
      p.appendChild(body);
      return;
    }

    const allMarked = results.every((r) => /question paper/i.test(r.title));
    if (!allMarked) {
      body.appendChild(
        h("p", "pqp-note", "These records are not marked as question papers in the library.")
      );
    }
    body.appendChild(
      h(
        "p",
        "pqp-count",
        `${results.length} ${allMarked ? "question paper" : "library record"}` +
          (results.length === 1 ? "" : "s")
      )
    );

    const list = h("div");
    results.forEach((r) => list.appendChild(resultRow(r)));
    body.appendChild(list);
    p.appendChild(body);
  }

  function pickCourse(course) {
    const label = course.code || course.title || "";

    const seq = ++searchSeq;
    const p = ensurePanel();
    p.innerHTML = "";
    p.appendChild(
      panelHeader({
        eyebrow: "Question papers",
        title: label || "Searching",
        subtitle: course.code && course.title ? course.title : "",
        onClose: closePanel,
      })
    );

    const body = h("div", "pqp-body");
    body.appendChild(h("p", "pqp-count", `Searching the library for ${label}…`));
    for (let i = 0; i < 3; i++) {
      const row = h("div", "pqp-item");
      row.appendChild(h("div", "pqp-file pqp-file--muted"));
      const main = h("div", "pqp-item-main");
      const line1 = h("div", "pqp-skeleton");
      line1.style.width = "84%";
      const line2 = h("div", "pqp-skeleton");
      line2.style.width = "42%";
      line2.style.marginTop = "8px";
      main.appendChild(line1);
      main.appendChild(line2);
      row.appendChild(main);
      body.appendChild(row);
    }
    p.appendChild(body);

    runPyqSearch(course, (results, url, query, isFallback, error) => {
      if (seq !== searchSeq || !panel || !document.contains(panel)) return;
      showResults(course, results, url, query, isFallback, error);
    });
  }

  /* ───────────── inline PYQ links on course rows ───────────── */

  function visibleActionCell(row) {
    const cells = Array.from(row.querySelectorAll("td"));
    for (let i = cells.length - 1; i >= 0; i--) {
      const style = window.getComputedStyle(cells[i]);
      if (style.display !== "none" && style.visibility !== "hidden") return cells[i];
    }
    return cells[cells.length - 1] || null;
  }

  function currentCourseFromPage() {
    const parts =
      window.PesuCourseFiles && typeof window.PesuCourseFiles.courseParts === "function"
        ? window.PesuCourseFiles.courseParts()
        : null;
    if (parts && (parts.code || parts.title)) {
      return { code: parts.code || "", title: parts.title || "" };
    }
    const heading = document.querySelector(
      ".coursecontent-navigation-area h2, .coursecontent-navigation-area h3, .page_header h2, .page_header h3"
    );
    const raw = String(heading?.textContent || "").replace(/\s+/g, " ").trim();
    if (!raw) return null;
    const m = raw.match(/^([A-Z]{1,4}\d{2}[A-Z0-9]+)\s*[-–:]\s*(.+)$/i);
    if (m) return { code: m[1].toUpperCase(), title: m[2].trim() };
    return { code: "", title: raw };
  }

  function injectCoursePagePyqButton() {
    const onCoursePage = Boolean(
      document.querySelector("#CourseContentId") ||
        document.querySelector("#courselistunit a[onclick*='handleclassUnit']") ||
        document.querySelector("[onclick*='handleclasscoursecontentunit']")
    );
    if (!onCoursePage) {
      const stale = document.getElementById("pesu-course-pyq-btn");
      if (stale) stale.remove();
      return;
    }
    const course = currentCourseFromPage();
    if (!course || (!course.code && !course.title)) return;

    const dlBar = document.getElementById("pcd-launch-bar");
    const anchor =
      dlBar ||
      document.getElementById("courselistunit") ||
      document.querySelector("#CourseContentId");
    if (!anchor) return;

    let btn = document.getElementById("pesu-course-pyq-btn");
    if (!btn) {
      btn = document.createElement("a");
      btn.id = "pesu-course-pyq-btn";
      btn.className = "pqp-link";
      btn.href = "#";
      btn.textContent = "PYQs";
      btn.style.marginLeft = dlBar ? "8px" : "0";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const live = currentCourseFromPage() || course;
        pickCourse(live);
      });
      btn.addEventListener("mousedown", (e) => e.stopPropagation());
    }
    btn.title = course.code ? `Question papers for ${course.code}` : `Question papers for ${course.title}`;

    if (dlBar) {
      if (btn.parentNode !== dlBar) dlBar.appendChild(btn);
    } else if (anchor.parentNode && btn.nextElementSibling !== anchor) {
      anchor.parentNode.insertBefore(btn, anchor);
    }
  }

  function injectInlinePyqLinks() {
    courseRows().forEach((row) => {
      if (row.querySelector(".pqp-link")) return;
      const code = courseCode(row);
      const title = courseTitle(row);
      if (!code && !title) return;
      row.dataset.pesuPyq = "1";

      // Put the link in the last visible Action cell to avoid row click navigation.
      const actionCell = visibleActionCell(row);
      if (!actionCell) return;

      const link = document.createElement("a");
      link.className = "pqp-link";
      link.textContent = "PYQs";
      link.href = "#";
      link.title = code ? `Question papers for ${code}` : `Question papers for ${title}`;
      link.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Read live row code/title at click time so switching semesters in-place
        // never searches using stale subject data from an earlier semester.
        pickCourse({ code: courseCode(row) || code, title: courseTitle(row) || title });
      });
      // Avoid triggering row onclick.
      link.addEventListener("mousedown", (e) => e.stopPropagation());
      actionCell.appendChild(link);
    });
    injectCoursePagePyqButton();
  }

  /* ───────────── update notifications ───────────── */

  function collectItems() {
    const items = new Set();
    const anchors = document.querySelectorAll("a[href]");
    anchors.forEach((a) => {
      const text = (a.textContent || "").replace(/\s+/g, " ").trim();
      const href = a.getAttribute("href") || "";
      if (!text || text.length < 3) return;
      if (!/slide|assignment|unit|module|doc|pdf|note|material|lab/i.test(text + " " + href)) return;
      items.add(text + "::" + href);
    });
    return Array.from(items);
  }

  function pageKey() {
    return "page:" + location.pathname + location.search;
  }

  async function checkForUpdates() {
    if (!chrome.runtime?.id || !chrome.storage?.local) return;

    const current = collectItems();
    if (current.length === 0) return;

    let stored = {};
    try {
      stored = await new Promise((resolve) => {
        chrome.storage.local.get({ [SEEN_KEY]: {} }, (r) => resolve(r || {}));
      });
    } catch {
      return;
    }

    const seen = (stored && stored[SEEN_KEY]) || {};
    const key = pageKey();
    const previous = new Set(seen[key] || []);
    const novel = current.filter((item) => !previous.has(item));

    if (previous.size > 0 && novel.length > 0) {
      const message =
        novel.length === 1
          ? `New item: ${novel[0].split("::")[0]}`
          : `${novel.length} new items on this page`;
      try {
        chrome.notifications.create({
          type: "basic",
          iconUrl:
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          title: "PESU Academy update",
          message,
          priority: 1,
        });
      } catch {
        /* notifications permission may be absent */
      }
    }

    seen[key] = current;
    const keys = Object.keys(seen);
    if (keys.length > 50) {
      keys.slice(0, keys.length - 50).forEach((k) => delete seen[k]);
    }
    try {
      chrome.storage.local.set({ [SEEN_KEY]: seen });
    } catch {
      /* ignore */
    }
  }

  /* ───────────── wire up ───────────── */

  function run() {
    ensureStyles();
    injectInlinePyqLinks();
    checkForUpdates();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run, { once: true });
  } else {
    run();
  }

  let queued = 0;
  const mo = new MutationObserver(() => {
    if (queued) return;
    queued = setTimeout(() => {
      queued = 0;
      injectInlinePyqLinks();
    }, 450);
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });

  setInterval(injectInlinePyqLinks, 2500);
  setInterval(checkForUpdates, 5 * 60 * 1000);
})();
