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

  const PYQ_SUBJECT_KEY = "pesuPyqSubject";
  const SEEN_KEY = "pesuSeenItems";
  const PYQ_BASE = "http://14.143.33.149/Search.aspx";

  /* ───────────── course/subject detection (MyCourses page) ───────────── */

  // PESU renders courses as rows: <tr id="rowWiseCourseContent_..."> with
  // cells: [Course Code, Course Title, Course Type, Status, Action].
  function courseRows() {
    return Array.from(document.querySelectorAll('tr[id^="rowWiseCourseContent_"]'));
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

  function searchLibrary(query, subjectName) {
    return new Promise((resolve) => {
      if (!chrome.runtime?.id) {
        resolve([]);
        return;
      }
      let settled = false;
      const done = (rows) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(rows);
      };
      const timer = setTimeout(() => done([]), 20000);
      try {
        chrome.runtime.sendMessage(
          { action: "searchLibraryPyqs", query, year: "", subjectName: subjectName || "" },
          (res) => {
            if (chrome.runtime?.lastError || !res || !res.ok) {
              done([]);
              return;
            }
            const data = res.data || {};
            const mapped = (data.results || []).map((r) => ({
              title: r.title,
              year: r.year || 0,
              href: r.downloadUrl || "",
            }));
            done(mapped);
          }
        );
      } catch {
        done([]);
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
        const codeMatches = await searchLibrary(primaryCode, title);
        if (codeMatches.length > 0) {
          onDone(codeMatches, PYQ_BASE, primaryCode, false);
          return;
        }

        // Only if the primary code had no subject-matching papers (e.g. code was
        // reassigned from another subject or has older codes), search by title
        // or the stripped key.
        const titleMatches = await searchLibrary(title, title);
        if (titleMatches.length > 0) {
          onDone(mergePyqResults([titleMatches]), PYQ_BASE, title, true);
          return;
        }

        const altKey = keys[1];
        if (altKey && altKey !== primaryCode) {
          const altMatches = await searchLibrary(altKey, title);
          if (altMatches.length > 0) {
            onDone(altMatches, PYQ_BASE, altKey, false);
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
        const mapped = await searchLibrary(query, title);
        if (mapped.length > 0) {
          onDone(mapped, PYQ_BASE, query, false);
          return;
        }
      }
      onDone([], PYQ_BASE, queries[0], false);
    } catch {
      onDone([], PYQ_BASE, primaryCode || title, false);
    }
  }

  /* ───────────── QP view / download ───────────── */

  function qpFileName(title) {
    const base = String(title || "")
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/[<>:"/\\|?*]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 90)
      .trim();
    return `${base || "question-paper"}.pdf`;
  }

  function setBtn(btn, text, pending) {
    btn.textContent = text;
    btn.disabled = Boolean(pending);
    btn.style.opacity = pending ? "0.7" : "1";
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
      { action: "OPEN_TAB", url: target, fallbackUrl: target },
      (res) => {
        if (!res || !res.ok) window.open(target, "_blank");
        done();
      }
    );
  }

  function downloadQp(result, btn) {
    setBtn(btn, "…", true);
    const url = result.href || "";
    if (!url || !chrome.runtime?.id) {
      setBtn(btn, "Save", false);
      if (url) window.open(url, "_blank");
      return;
    }
    const filename = `PESU_QPs/${qpFileName(result.title)}`;
    chrome.runtime.sendMessage({ action: "DOWNLOAD_URL", url, filename }, (res) => {
      if (res && res.ok) {
        setBtn(btn, "Saved", false);
      } else {
        setBtn(btn, "Save", false);
        window.open(url, "_blank");
      }
    });
  }

  /* ───────────── UI panel ───────────── */

  const PANEL_STYLE_ID = "pesu-pyq-style";
  const PANEL_CSS = `
#pesu-pyq-panel{position:fixed;right:20px;bottom:20px;width:392px;max-width:calc(100vw - 32px);max-height:min(600px,72vh);display:flex;flex-direction:column;background:#fdfdfa;color:#232620;border:1px solid #e2ded2;border-radius:14px;box-shadow:0 1px 2px rgba(35,31,22,.05),0 18px 40px -18px rgba(35,31,22,.32);font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;z-index:2147483647;overflow:hidden;animation:pqp-rise .16s ease-out}
#pesu-pyq-panel *{box-sizing:border-box}
@keyframes pqp-rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes pqp-shimmer{from{background-position:100% 0}to{background-position:-100% 0}}
@media (prefers-reduced-motion:reduce){#pesu-pyq-panel{animation:none}.pqp-skeleton{animation:none}}
.pqp-head{display:flex;align-items:flex-start;gap:10px;padding:14px 14px 12px;border-bottom:1px solid #eeeadf;background:#fdfdfa}
.pqp-head-main{flex:1;min-width:0}
.pqp-eyebrow{font-size:10px;font-weight:600;letter-spacing:.09em;text-transform:uppercase;color:#9a917e}
.pqp-title{margin:2px 0 0;font-size:15px;font-weight:600;letter-spacing:-.01em;color:#232620;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pqp-sub{margin:1px 0 0;font-size:11.5px;color:#7b7568;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pqp-head-actions{display:flex;gap:4px;flex:none}
.pqp-icon{width:28px;height:28px;display:grid;place-items:center;padding:0;border:1px solid transparent;border-radius:8px;background:transparent;color:#8a8475;cursor:pointer;transition:background .12s,color .12s}
.pqp-icon:hover{background:#f0ece1;color:#3c3a32}
.pqp-icon:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
.pqp-glyph svg{display:block;width:15px;height:15px}
.pqp-body{flex:1;padding:12px 14px 16px;overflow:auto}
.pqp-hint{margin:0 0 10px;font-size:12px;color:#7b7568}
.pqp-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.pqp-course{display:flex;flex-direction:column;gap:1px;padding:7px 10px;border:1px solid #e5e0d3;border-radius:9px;background:#fff;color:#232620;font:inherit;text-align:left;cursor:pointer;transition:border-color .12s,box-shadow .12s}
.pqp-course:hover{border-color:#c3b28a;box-shadow:0 1px 3px rgba(35,31,22,.07)}
.pqp-course:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
.pqp-course b{font-size:12px;font-weight:600;letter-spacing:.01em}
.pqp-course span{overflow:hidden;font-size:11px;color:#8a8475;white-space:nowrap;text-overflow:ellipsis}
.pqp-search{display:flex;gap:7px;margin-top:12px}
.pqp-input{flex:1;min-width:0;padding:7px 9px;border:1px solid #e5e0d3;border-radius:8px;background:#fff;color:#232620;font-family:inherit;font-size:12.5px;outline:none}
.pqp-input::placeholder{color:#a29b8b}
.pqp-input:focus{border-color:#b9a87f;box-shadow:0 0 0 3px rgba(185,168,127,.18)}
.pqp-btn{padding:7px 13px;border:1px solid #2f3a2f;border-radius:8px;background:#2f3a2f;color:#f8f6ef;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer;transition:background .12s}
.pqp-btn:hover{background:#3c4a3c}
.pqp-btn:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
.pqp-count{margin:0 0 2px;font-size:11.5px;color:#8a8475}
.pqp-item{display:flex;gap:10px;padding:11px 0;border-bottom:1px solid #f0ece1}
.pqp-item:last-child{padding-bottom:2px;border-bottom:none}
.pqp-file{flex:none;width:27px;height:34px;display:grid;place-items:center;border:1px solid #e0dacb;border-radius:4px;background:#fff;color:#a89c82;font-size:8.5px;font-weight:700;letter-spacing:.04em}
.pqp-file--muted{background:#f6f2e8}
.pqp-item-main{flex:1;min-width:0}
.pqp-name{display:block;font-size:12.5px;line-height:1.42;color:#33362e;text-decoration:none;cursor:default}
a.pqp-name{cursor:pointer}
a.pqp-name:hover{color:#1f4d3a;text-decoration:underline;text-underline-offset:2px}
.pqp-actions{display:flex;gap:7px;margin-top:6px}
.pqp-mini{padding:2px 10px;border:1px solid #d9d3c4;border-radius:6px;background:#fff;color:#4d4a3f;font-family:inherit;font-size:11px;font-weight:600;cursor:pointer;transition:background .12s,border-color .12s}
.pqp-mini:hover{background:#f4f1e8;border-color:#c3b28a}
.pqp-mini:disabled{opacity:.6;cursor:default}
.pqp-mini:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
.pqp-mini--solid{border-color:#2f3a2f;background:#2f3a2f;color:#f8f6ef}
.pqp-mini--solid:hover{border-color:#3c4a3c;background:#3c4a3c}
.pqp-note{margin:0 0 9px;padding:6px 9px;border-left:2px solid #c9a86a;border-radius:0 6px 6px 0;background:#faf6ec;color:#7a6538;font-size:11.5px}
.pqp-empty{padding:22px 8px;color:#948d7d;font-size:12px;text-align:center}
.pqp-empty b{display:block;margin-bottom:2px;color:#4d4a3f;font-size:13px;font-weight:600}
.pqp-skeleton{height:10px;border-radius:4px;background:linear-gradient(90deg,#eee9dd 25%,#f6f2e8 37%,#eee9dd 63%);background-size:400% 100%;animation:pqp-shimmer 1.1s ease-in-out infinite}
.pqp-link{display:inline-flex;align-items:center;gap:4px;padding:1px 9px;border:1px solid #d9d3c4;border-radius:999px;background:#fffdf7;color:#6b5a33;font-size:11px;font-weight:600;line-height:1.7;text-decoration:none;cursor:pointer;vertical-align:middle;transition:background .12s,border-color .12s,color .12s}
.pqp-link:hover{border-color:#b9a87f;background:#f6f1e3;color:#4d4021}
.pqp-link:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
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

    const main = h("div", "pqp-item-main");
    // Only link to a real paper file — never send people to the library site.
    const name = document.createElement(result.href ? "a" : "span");
    name.className = "pqp-name";
    name.textContent = result.title;
    if (result.href) {
      name.href = result.href;
      name.target = "_blank";
      name.rel = "noopener";
      name.title = "Open this paper";
    }
    main.appendChild(name);

    const actions = h("div", "pqp-actions");
    const open = h("button", "pqp-mini pqp-mini--solid", "Open");
    open.type = "button";
    open.addEventListener("click", () => viewQp(result, open));
    const save = h("button", "pqp-mini", "Save");
    save.type = "button";
    save.addEventListener("click", () => downloadQp(result, save));
    actions.appendChild(open);
    actions.appendChild(save);
    main.appendChild(actions);

    item.appendChild(main);
    return item;
  }

  function showResults(course, results, fallbackUrl, query, isFallback) {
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
    try {
      chrome.storage.local.set({ [PYQ_SUBJECT_KEY]: label });
    } catch {
      /* ignore */
    }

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

    runPyqSearch(course, (results, url, query, isFallback) => {
      if (seq !== searchSeq || !panel || !document.contains(panel)) return;
      showResults(course, results, url, query, isFallback);
    });
  }

  /* ───────────── inline PYQ links on course rows ───────────── */

  function injectInlinePyqLinks() {
    courseRows().forEach((row) => {
      if (row.querySelector(".pqp-link")) return;
      const code = courseCode(row);
      const title = courseTitle(row);
      if (!code && !title) return;
      row.dataset.pesuPyq = "1";

      // Put the link in the Action cell (last td) to avoid row click navigation.
      const cells = row.querySelectorAll("td");
      const actionCell = cells[cells.length - 1];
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
    }, 600);
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });

  setInterval(checkForUpdates, 5 * 60 * 1000);
})();
