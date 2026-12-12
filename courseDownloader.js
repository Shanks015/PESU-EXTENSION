// Course-file downloader UI.
//
// A small "Download" tab sits with the course unit tabs. It opens a paper-style
// panel where units and resource categories are picked, then the files are
// scanned and packed by courseFiles.js.
(function () {
  "use strict";

  if (window.top !== window.self) return;
  if (window.__pesuCourseDownloader) return;
  window.__pesuCourseDownloader = true;

  const Files = window.PesuCourseFiles;
  if (!Files) return;

  const STYLE_ID = "pcd-style";
  const PANEL_ID = "pcd-panel";
  const TAB_ID = "pcd-tab";
  const LAUNCH_BAR_ID = "pcd-launch-bar";
  const LAUNCH_ID = "pcd-launch";

  const state = {
    panel: null,
    ctx: null,
    units: [],
    selectedUnits: new Set(),
    types: new Set(Files.TYPES.map((type) => type.label)),
    mode: "byUnitType",
    counts: {},
    scan: null,
    scanKey: "",
    running: false,
    cancelled: false,
    closed: false,
    progress: null,
  };

  /* ───────────── tiny DOM helpers ───────────── */

  function h(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  function svg(paths, size) {
    const wrap = document.createElement("span");
    wrap.className = "pcd-glyph";
    wrap.innerHTML =
      `<svg viewBox="0 0 ${size || 18} ${size || 18}" fill="none" stroke="currentColor" ` +
      `stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      paths +
      "</svg>";
    return wrap;
  }

  const GLYPHS = {
    close: '<path d="M5.5 5.5l7 7M12.5 5.5l-7 7"/>',
    download:
      '<path d="M9 3.5v7.2"/><path d="m6 8 3 3 3-3"/><path d="M4 13.5v.8c0 .9.7 1.7 1.7 1.7h6.6c1 0 1.7-.8 1.7-1.7v-.8"/>',
    folder:
      '<path d="M3.2 5.6c0-.7.6-1.3 1.3-1.3h2.6l1.2 1.3h5.2c.7 0 1.3.6 1.3 1.3v5.5c0 .7-.6 1.3-1.3 1.3H4.5c-.7 0-1.3-.6-1.3-1.3z"/>',
    check: '<path d="m4.5 9.2 3 3 6-6.4"/>',
    back: '<path d="M10.5 4.5 6 9l4.5 4.5"/><path d="M6 9h7"/>',
    refresh:
      '<path d="M14.5 9a5.5 5.5 0 1 1-1.6-3.9"/><path d="M14.5 3.5v3.2h-3.2"/>',
  };

  function iconButton(name, label, onClick) {
    const button = h("button", "pcd-icon");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.appendChild(svg(GLYPHS[name] || GLYPHS.close));
    button.addEventListener("click", onClick);
    return button;
  }

  function textButton(label, onClick, className) {
    const button = h("button", className || "pcd-quick", label);
    button.type = "button";
    button.addEventListener("click", onClick);
    return button;
  }

  function checkbox(checked, onChange, label) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "pcd-check";
    input.checked = Boolean(checked);
    if (label) input.setAttribute("aria-label", label);
    input.addEventListener("change", () => onChange(input.checked));
    return input;
  }

  function radio(checked, name, value, onChange) {
    const input = document.createElement("input");
    input.type = "radio";
    input.className = "pcd-radio";
    input.name = name;
    input.value = value;
    input.checked = checked;
    input.addEventListener("change", () => {
      if (input.checked) onChange(value);
    });
    return input;
  }

  /* ───────────── styles ───────────── */

  const CSS = `
#pcd-panel{position:fixed;right:22px;bottom:22px;width:408px;max-width:calc(100vw - 30px);max-height:min(700px,80vh);display:flex;flex-direction:column;background:#fdfdfa;color:#232620;border:1px solid #e2ded2;border-radius:15px;box-shadow:0 1px 2px rgba(35,31,22,.05),0 22px 48px -20px rgba(35,31,22,.34);font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;z-index:2147483646;overflow:hidden;animation:pcd-rise .17s ease-out}
#pcd-panel *{box-sizing:border-box}
#pcd-panel button,#pcd-panel input{font-family:inherit}
@keyframes pcd-rise{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:none}}
@keyframes pcd-shimmer{from{background-position:100% 0}to{background-position:-100% 0}}
@media (prefers-reduced-motion:reduce){#pcd-panel{animation:none}.pcd-skeleton{animation:none}}
.pcd-head{display:flex;align-items:flex-start;gap:10px;padding:15px 15px 12px;border-bottom:1px solid #eeeadf}
.pcd-head-main{flex:1;min-width:0}
.pcd-eyebrow{font-size:10px;font-weight:600;letter-spacing:.11em;text-transform:uppercase;color:#9a917e}
.pcd-title{margin:2px 0 0;font-family:Georgia,"Iowan Old Style","Times New Roman",serif;font-size:18px;font-weight:600;letter-spacing:-.015em;color:#232620;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pcd-sub{margin:2px 0 0;font-size:11.5px;color:#7b7568;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pcd-head-actions{display:flex;gap:2px;flex:none}
.pcd-icon{width:28px;height:28px;display:grid;place-items:center;padding:0;border:1px solid transparent;border-radius:8px;background:transparent;color:#8a8475;cursor:pointer;transition:background .12s,color .12s}
.pcd-icon:hover{background:#f0ece1;color:#3c3a32}
.pcd-icon:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
.pcd-glyph svg{display:block;width:15px;height:15px}
.pcd-body{flex:1;padding:14px 15px 4px;overflow:auto}
.pcd-section{margin:0 0 17px}
.pcd-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 7px}
.pcd-label{font-size:10px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#9a917e}
.pcd-label b{font-family:Georgia,serif;font-weight:600;color:#b3a888;margin-right:5px;letter-spacing:0}
.pcd-quick{padding:0;border:none;background:none;color:#8a7a52;font-size:11px;font-weight:600;cursor:pointer}
.pcd-quick + .pcd-quick{margin-left:10px}
.pcd-quick:hover{color:#5b4b26;text-decoration:underline;text-underline-offset:2px}
.pcd-quick:focus-visible{outline:2px solid #b9a87f;outline-offset:2px;border-radius:3px}
.pcd-units{border:1px solid #e8e3d6;border-radius:9px;background:#fff;max-height:150px;overflow:auto}
.pcd-unit{display:flex;align-items:flex-start;gap:9px;padding:8px 10px;border-bottom:1px solid #f2eee3;cursor:pointer;transition:background .1s}
.pcd-unit:last-child{border-bottom:none}
.pcd-unit:hover{background:#fbf8f0}
.pcd-unit-main{flex:1;min-width:0}
.pcd-unit-name{display:block;font-size:12px;line-height:1.4;color:#33362e}
.pcd-unit-no{flex:none;width:22px;font-family:Georgia,serif;font-size:11px;color:#b3a888;padding-top:1px}
.pcd-check{appearance:none;-webkit-appearance:none;flex:none;width:15px;height:15px;margin:2px 0 0;border:1px solid #cfc7b4;border-radius:4px;background:#fff;cursor:pointer;position:relative;transition:background .12s,border-color .12s}
.pcd-check:hover{border-color:#b9a87f}
.pcd-check:checked{background:#2f3a2f;border-color:#2f3a2f}
.pcd-check:checked::after{content:"";position:absolute;left:4px;top:1.2px;width:4px;height:7px;border:solid #f8f6ef;border-width:0 1.5px 1.5px 0;transform:rotate(42deg)}
.pcd-check:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
.pcd-types{display:flex;flex-wrap:wrap;gap:6px}
.pcd-type{display:inline-flex;align-items:center;gap:5px;padding:4px 9px 4px 7px;border:1px solid #ddd6c5;border-radius:999px;background:#fff;color:#4d4a3f;font-size:11.5px;font-weight:600;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
.pcd-type:hover{border-color:#c3b28a;background:#fbf8f0}
.pcd-type[aria-pressed="true"]{background:#2f3a2f;border-color:#2f3a2f;color:#f8f6ef}
.pcd-type:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
.pcd-tick{width:11px;height:11px;display:grid;place-items:center;border:1px solid #cfc7b4;border-radius:50%;color:transparent;font-size:8px;line-height:1}
.pcd-type[aria-pressed="true"] .pcd-tick{border-color:rgba(248,246,239,.55);color:#f8f6ef}
.pcd-count{font-family:Georgia,serif;font-size:10.5px;opacity:.72}
.pcd-modes{display:flex;flex-direction:column;gap:6px}
.pcd-mode{display:flex;align-items:flex-start;gap:9px;padding:9px 10px;border:1px solid #e5e0d3;border-radius:9px;background:#fff;cursor:pointer;transition:border-color .12s,background .12s,box-shadow .12s}
.pcd-mode:hover{border-color:#d5cbb4}
.pcd-mode[data-on="true"]{border-color:#c3b28a;background:#fbf7ec;box-shadow:inset 2px 0 0 #b9a87f}
.pcd-mode:focus-within{outline:2px solid #b9a87f;outline-offset:1px}
.pcd-radio{appearance:none;-webkit-appearance:none;flex:none;width:15px;height:15px;margin:2px 0 0;border:1px solid #cfc7b4;border-radius:50%;background:#fff;cursor:pointer;transition:border .12s}
.pcd-radio:checked{border:4px solid #2f3a2f}
.pcd-mode-main{min-width:0}
.pcd-mode b{display:block;font-size:12px;font-weight:600;color:#33362e;line-height:1.35}
.pcd-mode span{display:block;margin-top:1px;font-size:11px;line-height:1.45;color:#8a8475}
.pcd-foot{padding:11px 15px 13px;border-top:1px solid #eeeadf;background:#fbf9f3}
.pcd-summary{margin:0 0 9px;font-size:11px;color:#8a8475;font-variant-numeric:tabular-nums}
.pcd-actions{display:flex;align-items:center;gap:7px}
.pcd-primary{flex:1;padding:8px 14px;border:1px solid #2f3a2f;border-radius:8px;background:#2f3a2f;color:#f8f6ef;font-size:12.5px;font-weight:600;letter-spacing:.01em;cursor:pointer;transition:background .12s,transform .08s}
.pcd-primary:hover{background:#3c4a3c}
.pcd-primary:active{transform:translateY(1px)}
.pcd-primary:disabled{opacity:.55;cursor:default;transform:none}
.pcd-primary:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
.pcd-secondary{flex:none;padding:8px 10px;border:1px solid transparent;border-radius:8px;background:transparent;color:#6b6a5f;font-size:11.5px;font-weight:600;cursor:pointer}
.pcd-secondary:hover{background:#f0ece1;color:#3c3a32}
.pcd-secondary:focus-visible{outline:2px solid #b9a87f;outline-offset:1px}
.pcd-hint{margin:9px 0 0;font-size:11px;line-height:1.5;color:#948d7d}
.pcd-error{margin:4px 0 12px;padding:9px 10px;border-left:2px solid #b56a4a;border-radius:0 6px 6px 0;background:#fbf1ec;color:#7d3f27;font-size:11.5px;line-height:1.55}
.pcd-error b{display:block;margin-bottom:1px;font-size:12px;color:#5f2e1d}
.pcd-status{margin:0 0 8px;font-size:12px;color:#4d4a3f;line-height:1.5;min-height:18px}
.pcd-meta{margin:7px 0 2px;font-size:10.5px;color:#9a917e;font-variant-numeric:tabular-nums}
.pcd-bar-wrap{height:5px;border-radius:3px;background:#eee9dd;overflow:hidden}
.pcd-bar{height:100%;width:0;background:#3f5a43;border-radius:3px;transition:width .22s ease}
.pcd-bar--idle{width:35%;animation:pcd-slide 1.2s ease-in-out infinite}
@keyframes pcd-slide{0%{margin-left:-35%}100%{margin-left:100%}}
.pcd-steps{margin:12px 0 2px;border-top:1px solid #f0ece1}
.pcd-step{display:flex;align-items:flex-start;gap:8px;padding:7px 0;border-bottom:1px solid #f4f0e6;font-size:11.5px;color:#4d4a3f}
.pcd-step:last-child{border-bottom:none}
.pcd-dot{flex:none;width:7px;height:7px;margin-top:5px;border-radius:50%;background:#d9d3c4}
.pcd-dot[data-state="run"]{background:#b9a87f;box-shadow:0 0 0 3px rgba(185,168,127,.18)}
.pcd-dot[data-state="ok"]{background:#3f7a52}
.pcd-dot[data-state="bad"]{background:#b56a4a}
.pcd-step-main{flex:1;min-width:0}
.pcd-step-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pcd-step-note{display:block;font-size:10.5px;color:#9a917e}
.pcd-empty{padding:18px 6px;text-align:center;color:#948d7d;font-size:12px}
.pcd-empty b{display:block;margin-bottom:2px;color:#4d4a3f;font-size:13px;font-weight:600}
.pcd-skeleton{height:10px;border-radius:4px;background:linear-gradient(90deg,#eee9dd 25%,#f6f2e8 37%,#eee9dd 63%);background-size:400% 100%;animation:pcd-shimmer 1.1s ease-in-out infinite}
.pcd-preview{border:1px solid #e8e3d6;border-radius:9px;background:#fff;overflow:hidden}
.pcd-preview-unit{padding:9px 10px;border-bottom:1px solid #f2eee3}
.pcd-preview-unit:last-child{border-bottom:none}
.pcd-preview-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:3px}
.pcd-preview-head b{font-size:12px;font-weight:600;color:#33362e}
.pcd-preview-head span{font-family:Georgia,serif;font-size:10.5px;color:#9a917e}
.pcd-preview-types{font-size:11px;color:#7b7568;line-height:1.6}
.pcd-preview-types span + span:before{content:" · ";color:#c3b28a}
.pcd-failures{margin:10px 0 0;font-size:11px;color:#8a5038}
.pcd-failures summary{cursor:pointer;font-weight:600}
.pcd-failures ul{margin:5px 0 0;padding-left:16px;line-height:1.55}
.pcd-result{padding:2px 0 4px}
.pcd-result-mark{width:30px;height:30px;display:grid;place-items:center;margin-bottom:8px;border:1px solid #c8d6c6;border-radius:50%;background:#f2f7ef;color:#3f7a52}
.pcd-result-mark .pcd-glyph svg{width:16px;height:16px}
.pcd-result h3{margin:0 0 2px;font-family:Georgia,serif;font-size:17px;font-weight:600;color:#2c332c}
.pcd-result p{margin:0;font-size:11.5px;line-height:1.55;color:#7b7568;word-break:break-word}
.pcd-result-stats{margin:11px 0 0;padding:9px 10px;border:1px solid #e8e3d6;border-radius:8px;background:#fff;font-size:11.5px;line-height:1.7;color:#4d4a3f;font-variant-numeric:tabular-nums}
.pcd-result-stats b{font-weight:600;color:#2c332c}
#pcd-launch-bar{display:flex;justify-content:flex-end;align-items:center;width:100%;margin:4px 0 8px}
#pcd-launch{display:inline-flex;align-items:center;gap:6px;margin:0;padding:6px 13px;border:1px solid #2f3a2f;border-radius:999px;background:#2f3a2f;color:#f8f6ef;box-shadow:0 1px 2px rgba(0,0,0,.08);font:600 12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;cursor:pointer;vertical-align:middle;white-space:nowrap;transition:background .12s,border-color .12s}
#pcd-launch:hover{background:#3c4a3c;border-color:#3c4a3c}
#pcd-launch .pcd-glyph svg{width:13px;height:13px}
html.pesu-dark-mode #pcd-launch{background:#355e4b;border-color:#4b8067;color:#f3f4f6;box-shadow:0 1px 3px rgba(0,0,0,.35)}
html.pesu-dark-mode #pcd-launch:hover{background:#3f7059;border-color:#5f9c7f}
`;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ───────────── panel shell ───────────── */

  function parts() {
    return Files.courseParts();
  }

  function closePanel() {
    if (state.panel) state.panel.remove();
    state.panel = null;
    state.running = false;
    state.cancelled = true;
    state.closed = true;
  }

  function ensurePanel() {
    ensureStyles();
    if (state.panel && document.body.contains(state.panel)) {
      return state.panel;
    }
    const panel = h("div");
    panel.id = PANEL_ID;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Course file download");
    panel.tabIndex = -1;
    document.body.appendChild(panel);
    state.panel = panel;
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closePanel();
      }
    });
    return panel;
  }

  function header(panel, subtitle) {
    const info = parts();
    const head = h("div", "pcd-head");
    const main = h("div", "pcd-head-main");
    main.appendChild(h("div", "pcd-eyebrow", "Course files"));
    main.appendChild(h("div", "pcd-title", info.code || "Course"));
    main.appendChild(h("div", "pcd-sub", subtitle || info.title || ""));
    const actions = h("div", "pcd-head-actions");
    actions.appendChild(iconButton("close", "Close", closePanel));
    head.appendChild(main);
    head.appendChild(actions);
    panel.appendChild(head);
  }

  function body() {
    const el = h("div", "pcd-body");
    const panel = ensurePanel();
    panel.appendChild(el);
    return el;
  }

  function footer() {
    const el = h("div", "pcd-foot");
    const panel = ensurePanel();
    panel.appendChild(el);
    return el;
  }

  /* ───────────── options ───────────── */

  function cleanupStaleTabs() {
    const tab = document.getElementById(TAB_ID);
    if (tab) tab.remove();
    const bar = document.getElementById(LAUNCH_BAR_ID);
    if (bar) bar.remove();
    const looseBtn = document.getElementById(LAUNCH_ID);
    if (looseBtn) looseBtn.remove();
  }

  function openPanel() {
    ensureStyles();
    state.closed = false;
    state.cancelled = false;
    const panel = ensurePanel();
    panel.innerHTML = "";
    header(panel);
    renderLoading();
    loadUnits();
  }

  function renderLoading() {
    const panel = ensurePanel();
    const existingBody = panel.querySelector(".pcd-body");
    const existingFoot = panel.querySelector(".pcd-foot");
    if (existingBody) existingBody.remove();
    if (existingFoot) existingFoot.remove();

    const content = body();
    const line = h("p", "pcd-status", "Reading this course…");
    content.appendChild(line);
    for (let i = 0; i < 3; i++) {
      const sk = h("div", "pcd-skeleton");
      sk.style.width = i === 0 ? "58%" : i === 1 ? "84%" : "41%";
      sk.style.margin = "10px 0";
      content.appendChild(sk);
    }
    const foot = footer();
    foot.appendChild(h("p", "pcd-summary", "Units and section names come from this course page."));
  }

  async function loadUnits() {
    try {
      const ctx = await Files.discoverCourse();
      if (state.closed) return;
      state.ctx = ctx;
      state.units = ctx.units || [];
      state.selectedUnits = new Set(state.units.map((_, index) => index));
      state.types = new Set(Files.TYPES.map((type) => type.label));
      state.counts = {};
      state.scan = null;
      state.scanKey = "";
      if (!state.units.length) {
        renderError(
          "No course content found",
          "Open a course unit first, then press Download again."
        );
        return;
      }
      renderOptions();
    } catch (err) {
      if (state.closed) return;
      renderError(
        "Could not read this course",
        err.message || String(err)
      );
    }
  }

  function renderError(title, message) {
    const panel = ensurePanel();
    const stale = panel.querySelectorAll(".pcd-body, .pcd-foot");
    stale.forEach((el) => el.remove());
    const content = body();
    const box = h("div", "pcd-error");
    box.appendChild(h("b", null, title));
    box.appendChild(document.createTextNode(message));
    content.appendChild(box);
    const foot = footer();
    const actions = h("div", "pcd-actions");
    const retry = h("button", "pcd-primary", "Try again");
    retry.type = "button";
    retry.addEventListener("click", () => {
      panel.innerHTML = "";
      header(panel);
      renderLoading();
      loadUnits();
    });
    actions.appendChild(retry);
    foot.appendChild(actions);
  }

  function unitIndex(unit) {
    if (!unit) return -1;
    if (unit.id) {
      const byId = state.units.findIndex(
        (candidate) => candidate.id && candidate.id === unit.id
      );
      if (byId >= 0) return byId;
    }
    return state.units.findIndex(
      (candidate) => candidate === unit || candidate.name === unit.name
    );
  }

  function selectedUnitObjects() {
    return state.units.filter((_, index) => state.selectedUnits.has(index));
  }

  function selectedTypeLabels() {
    return Files.TYPES.map((type) => type.label).filter((label) =>
      state.types.has(label)
    );
  }

  function modeTitle(mode) {
    if (mode === "single") return "One PDF for the whole course";
    if (mode === "asis") return "Keep files as they are";
    return "One PDF per unit & category";
  }

  function modeDescription(mode) {
    if (mode === "single") {
      return "All selected PDFs in one document, in unit order. Non-PDF files go to Originals/ in the ZIP.";
    }
    if (mode === "asis") {
      return "Every original file, in a folder per unit and category. Nothing is merged.";
    }
    return "Unit_1_Slides.pdf, Unit_1_QB.pdf, … Non-PDF files stay in the ZIP unchanged.";
  }

  function totalPreviewFiles() {
    let total = 0;
    if (!state.scan) return 0;
    state.scan.units.forEach((entry) => {
      const index = unitIndex(entry.unit);
      if (index < 0 || !state.selectedUnits.has(index)) return;
      entry.groups.forEach((group) => {
        if (!state.types.has(group.typeLabel)) return;
        total += group.items.length;
      });
    });
    return total;
  }

  function refreshSummary() {
    const summary = state.panel && state.panel.querySelector(".pcd-summary");
    if (!summary) return;
    const units = state.selectedUnits.size;
    const types = state.types.size;
    const files = totalPreviewFiles();
    const pieces = [
      `${units} ${units === 1 ? "unit" : "units"}`,
      `${types} ${types === 1 ? "category" : "categories"}`,
      modeTitle(state.mode).toLowerCase(),
    ];
    if (files) pieces.push(`${files} files`);
    summary.textContent = pieces.join(" · ");
  }

  function renderOptions() {
    const panel = ensurePanel();
    const stale = panel.querySelectorAll(".pcd-body, .pcd-foot");
    stale.forEach((el) => el.remove());

    const content = body();

    // 01 — units
    const unitsSection = h("div", "pcd-section");
    const unitsHead = h("div", "pcd-section-head");
    const unitsLabel = h("div", "pcd-label");
    unitsLabel.appendChild(h("b", null, "01"));
    unitsLabel.appendChild(document.createTextNode("Units"));
    const unitQuick = h("div");
    unitQuick.appendChild(
      textButton("All", () => {
        state.selectedUnits = new Set(state.units.map((_, index) => index));
        renderOptions();
      })
    );
    unitQuick.appendChild(
      textButton("None", () => {
        state.selectedUnits = new Set();
        renderOptions();
      })
    );
    unitsHead.appendChild(unitsLabel);
    unitsHead.appendChild(unitQuick);
    unitsSection.appendChild(unitsHead);

    const list = h("div", "pcd-units");
    state.units.forEach((unit, index) => {
      const row = h("label", "pcd-unit");
      const box = checkbox(
        state.selectedUnits.has(index),
        (checked) => {
          if (checked) state.selectedUnits.add(index);
          else state.selectedUnits.delete(index);
          refreshSummary();
        },
        `Download ${unit.name}`
      );
      row.appendChild(box);
      row.appendChild(h("span", "pcd-unit-no", String(index + 1).padStart(2, "0")));
      const main = h("span", "pcd-unit-main");
      main.appendChild(h("span", "pcd-unit-name", unit.name));
      row.appendChild(main);
      list.appendChild(row);
    });
    unitsSection.appendChild(list);
    content.appendChild(unitsSection);

    // 02 — categories
    const typesSection = h("div", "pcd-section");
    const typesHead = h("div", "pcd-section-head");
    const typesLabel = h("div", "pcd-label");
    typesLabel.appendChild(h("b", null, "02"));
    typesLabel.appendChild(document.createTextNode("What to download"));
    const typeQuick = h("div");
    typeQuick.appendChild(
      textButton("All", () => {
        state.types = new Set(Files.TYPES.map((type) => type.label));
        renderOptions();
      })
    );
    typeQuick.appendChild(
      textButton("None", () => {
        state.types = new Set();
        renderOptions();
      })
    );
    typesHead.appendChild(typesLabel);
    typesHead.appendChild(typeQuick);
    typesSection.appendChild(typesHead);

    const chips = h("div", "pcd-types");
    Files.TYPES.forEach((type) => {
      const on = state.types.has(type.label);
      const chip = h("button", "pcd-type");
      chip.type = "button";
      chip.setAttribute("aria-pressed", on ? "true" : "false");
      const tick = h("span", "pcd-tick", "✓");
      chip.appendChild(tick);
      chip.appendChild(document.createTextNode(type.label));
      if (state.counts[type.label] != null) {
        chip.appendChild(h("span", "pcd-count", String(state.counts[type.label])));
      }
      chip.addEventListener("click", () => {
        if (state.types.has(type.label)) state.types.delete(type.label);
        else state.types.add(type.label);
        chip.setAttribute("aria-pressed", state.types.has(type.label) ? "true" : "false");
        refreshSummary();
      });
      chips.appendChild(chip);
    });
    typesSection.appendChild(chips);
    content.appendChild(typesSection);

    // 03 — save shape
    const modeSection = h("div", "pcd-section");
    const modeHead = h("div", "pcd-section-head");
    const modeLabel = h("div", "pcd-label");
    modeLabel.appendChild(h("b", null, "03"));
    modeLabel.appendChild(document.createTextNode("How to save"));
    modeHead.appendChild(modeLabel);
    modeSection.appendChild(modeHead);

    const modes = h("div", "pcd-modes");
    [
      ["byUnitType", "One PDF per unit & category"],
      ["single", "One PDF for the whole course"],
      ["asis", "Keep files as they are (ZIP)"],
    ].forEach(([mode, title]) => {
      const card = h("label", "pcd-mode");
      card.dataset.on = state.mode === mode ? "true" : "false";
      const input = radio(state.mode === mode, "pcd-mode", mode, (value) => {
        state.mode = value;
        Array.from(modes.children).forEach((child) => {
          child.dataset.on = child === card ? "true" : "false";
        });
        refreshSummary();
      });
      card.appendChild(input);
      const main = h("span", "pcd-mode-main");
      main.appendChild(h("b", null, title));
      main.appendChild(h("span", null, modeDescription(mode)));
      card.appendChild(main);
      modes.appendChild(card);
    });
    modeSection.appendChild(modes);
    content.appendChild(modeSection);

    const foot = footer();
    const summary = h("p", "pcd-summary");
    foot.appendChild(summary);
    const actions = h("div", "pcd-actions");
    const preview = h("button", "pcd-secondary", "Preview files");
    preview.type = "button";
    preview.addEventListener("click", () => runFlow(true));
    const download = h("button", "pcd-primary", "Download");
    download.type = "button";
    download.addEventListener("click", () => runFlow(false));
    actions.appendChild(download);
    actions.appendChild(preview);
    foot.appendChild(actions);
    refreshSummary();
  }

  /* ───────────── run view ───────────── */

  function renderRun(title) {
    const panel = ensurePanel();
    const stale = panel.querySelectorAll(".pcd-body, .pcd-foot");
    stale.forEach((el) => el.remove());
    const content = body();
    const status = h("p", "pcd-status", title);
    const barWrap = h("div", "pcd-bar-wrap");
    const bar = h("div", "pcd-bar pcd-bar--idle");
    barWrap.appendChild(bar);
    const meta = h("div", "pcd-meta", "");
    const steps = h("div", "pcd-steps");
    content.appendChild(status);
    content.appendChild(barWrap);
    content.appendChild(meta);
    content.appendChild(steps);

    const foot = footer();
    const actions = h("div", "pcd-actions");
    const cancel = h("button", "pcd-secondary", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => {
      state.cancelled = true;
      cancel.disabled = true;
      cancel.textContent = "Cancelling…";
      status.textContent = "Stopping after the current step…";
    });
    actions.appendChild(h("span", "pcd-summary", "Keep this tab open."));
    actions.appendChild(cancel);
    foot.appendChild(actions);

    state.progress = {
      status,
      bar,
      barWrap,
      meta,
      steps,
      total: 0,
      found: 0,
    };
    return state.progress;
  }

  function setProgress(done, total, label, extra) {
    const view = state.progress;
    if (!view) return;
    if (label) view.status.textContent = label;
    view.bar.classList.remove("pcd-bar--idle");
    if (total > 0) {
      view.bar.style.width = `${Math.max(0, Math.min(100, (done / total) * 100))}%`;
    }
    const pieces = [];
    if (total > 0) pieces.push(`${done} / ${total}`);
    if (extra) pieces.push(extra);
    view.meta.textContent = pieces.join(" · ");
  }

  function initSteps(units) {
    const view = state.progress;
    if (!view) return;
    view.steps.innerHTML = "";
    view.stepEls = units.map((unit, index) => {
      const row = h("div", "pcd-step");
      const dot = h("span", "pcd-dot");
      const main = h("span", "pcd-step-main");
      const name = h("span", "pcd-step-name", unit.name || `Unit ${index + 1}`);
      const note = h("span", "pcd-step-note", "Waiting");
      main.appendChild(name);
      main.appendChild(note);
      row.appendChild(dot);
      row.appendChild(main);
      view.steps.appendChild(row);
      return { row, dot, note };
    });
  }

  function markStep(index, note, kind) {
    const view = state.progress;
    if (!view || !view.stepEls || !view.stepEls[index]) return;
    const step = view.stepEls[index];
    step.dot.dataset.state = kind || "run";
    if (note) step.note.textContent = note;
  }

  function scanKeyFor() {
    return JSON.stringify({
      courseId: (state.ctx && state.ctx.courseId) || "",
      units: Array.from(state.selectedUnits).sort((a, b) => a - b),
      types: selectedTypeLabels(),
    });
  }

  async function runFlow(preview) {
    if (state.running) return;
    const units = selectedUnitObjects();
    const labels = selectedTypeLabels();
    if (!units.length) {
      flashFoot("Pick at least one unit.");
      return;
    }
    if (!labels.length) {
      flashFoot("Pick at least one category.");
      return;
    }

    state.running = true;
    state.cancelled = false;
    renderRun(preview ? "Scanning files…" : "Scanning this course…");
    const view = state.progress;
    view.total = 0;
    initSteps(units);

    const key = scanKeyFor();
    try {
      let scan = state.scan && state.scanKey === key ? state.scan : null;
      if (!scan) {
        scan = await Files.scanSelection(
          state.ctx,
          units,
          labels,
          {
            onUnit: ({ unit, index, count }) => {
              setProgress(index, count, `Reading ${unit.name}…`);
              markStep(index, "Reading classes…", "run");
            },
            onRequest: ({ unit, className, typeLabel, done, total, found }) => {
              const index = units.findIndex(
                (candidate) =>
                  (unit.id && candidate.id === unit.id) ||
                  candidate.name === unit.name
              );
              setProgress(done, total, `${className} · ${typeLabel}`, `${found || 0} found`);
              markStep(index, `${found || 0} files so far`, "run");
            },
          },
          () => state.cancelled
        );
        state.scan = scan;
        state.scanKey = key;
      }

      if (state.closed) {
        state.running = false;
        return;
      }

      state.counts = {};
      scan.units.forEach((entry) => {
        entry.groups.forEach((group) => {
          state.counts[group.typeLabel] =
            (state.counts[group.typeLabel] || 0) + group.items.length;
        });
        const index = units.findIndex(
          (candidate) =>
            (entry.unit.id && candidate.id === entry.unit.id) ||
            candidate.name === entry.unit.name
        );
        const total = entry.groups.reduce((sum, group) => sum + group.items.length, 0);
        markStep(index, `${total} files`, total > 0 ? "ok" : "bad");
      });

      if (preview) {
        state.running = false;
        renderPreview(scan);
        return;
      }

      await startDownload(scan);
    } catch (err) {
      state.running = false;
      handleRunError(err);
    }
  }

  function flashFoot(message) {
    const summary = state.panel && state.panel.querySelector(".pcd-summary");
    if (!summary) return;
    const previous = summary.textContent;
    summary.textContent = message;
    summary.style.color = "#8a5038";
    setTimeout(() => {
      summary.textContent = previous;
      summary.style.color = "";
    }, 2200);
  }

  function renderPreview(scan) {
    if (state.closed) return;
    const panel = ensurePanel();
    const stale = panel.querySelectorAll(".pcd-body, .pcd-foot");
    stale.forEach((el) => el.remove());
    const content = body();

    const total = totalPreviewFiles();
    content.appendChild(
      h(
        "p",
        "pcd-status",
        total
          ? `${total} ${total === 1 ? "file" : "files"} found. Nothing has been downloaded yet.`
          : "No downloadable files were found in this selection."
      )
    );

    const list = h("div", "pcd-preview");
    scan.units.forEach((entry) => {
      if (!entry.classes.length) {
        const empty = h("div", "pcd-preview-unit");
        const head = h("div", "pcd-preview-head");
        head.appendChild(h("b", null, entry.unit.name));
        head.appendChild(h("span", null, "no classes"));
        empty.appendChild(head);
        list.appendChild(empty);
        return;
      }
      const count = entry.groups.reduce((sum, group) => sum + group.items.length, 0);
      const box = h("div", "pcd-preview-unit");
      const head = h("div", "pcd-preview-head");
      head.appendChild(h("b", null, entry.unit.name));
      head.appendChild(h("span", null, `${count} ${count === 1 ? "file" : "files"}`));
      box.appendChild(head);
      const types = h("div", "pcd-preview-types");
      entry.groups.forEach((group) => {
        if (!group.items.length) return;
        const span = h("span", null, `${group.typeLabel} ${group.items.length}`);
        types.appendChild(span);
      });
      if (!types.childNodes.length) {
        types.appendChild(h("span", null, "nothing selected in this unit"));
      }
      box.appendChild(types);
      list.appendChild(box);
    });
    content.appendChild(list);

    const failures = scan.units.flatMap((entry) => entry.failures || []);
    if (scan.failures && scan.failures.length) failures.push(...scan.failures);
    if (failures.length) {
      const details = h("details", "pcd-failures");
      details.appendChild(h("summary", null, `${failures.length} notes`));
      const ul = document.createElement("ul");
      failures.slice(0, 30).forEach((failure) => {
        ul.appendChild(
          h("li", null, `${failure.label} - ${failure.reason}`)
        );
      });
      details.appendChild(ul);
      content.appendChild(details);
    }

    const foot = footer();
    const summary = h(
      "p",
      "pcd-summary",
      `${state.selectedUnits.size} units · ${state.types.size} categories · ${modeTitle(state.mode).toLowerCase()}`
    );
    foot.appendChild(summary);
    const actions = h("div", "pcd-actions");
    const back = h("button", "pcd-secondary", "Back");
    back.type = "button";
    back.addEventListener("click", renderOptions);
    const go = h(
      "button",
      "pcd-primary",
      total ? `Download ${total} files` : "Back to options"
    );
    go.type = "button";
    go.disabled = total === 0;
    go.addEventListener("click", async () => {
      if (!total) return;
      state.running = true;
      state.cancelled = false;
      const unitList = selectedUnitObjects();
      renderRun("Preparing files…");
      state.progress.total = 0;
      initSteps(unitList);
      try {
        await startDownload(state.scan);
      } catch (err) {
        state.running = false;
        handleRunError(err);
      }
    });
    actions.appendChild(go);
    actions.appendChild(back);
    foot.appendChild(actions);
  }

  async function startDownload(scan) {
    const view = renderRun("Preparing the PDF/ZIP helpers…");
    const units = selectedUnitObjects();
    initSteps(units);

    const expected = {};
    units.forEach((unit, index) => {
      const entry = scan.units.find(
        (candidate) =>
          (unit.id && candidate.unit.id === unit.id) ||
          candidate.unit.name === unit.name
      );
      expected[index] = entry
        ? entry.groups.reduce((sum, group) => sum + group.items.length, 0)
        : 0;
    });
    view.unitDone = {};
    units.forEach((unit, index) => {
      if (!expected[index]) markStep(index, "no files", "bad");
    });

    try {
      await Files.ensureLibs();
    } catch (err) {
      state.running = false;
      handleRunError(err);
      return;
    }

    setProgress(0, 0, "Fetching files…");
    try {
      const result = await Files.buildOutput(
        state.ctx,
        scan,
        state.mode,
        {
          onFile: ({ done, total, item, unit, bytesSoFar }) => {
            const index = units.findIndex(
              (candidate) =>
                (unit.id && candidate.id === unit.id) ||
                candidate.name === unit.name
            );
            const unitDone = (view.unitDone[index] || 0) + 1;
            view.unitDone[index] = unitDone;
            setProgress(
              done,
              total,
              `${item.title}`,
              `${formatBytes(bytesSoFar)} fetched`
            );
            markStep(
              index,
              `${unitDone} of ${expected[index] || total} files`,
              "run"
            );
          },
          onPack: ({ done, total, percent }) => {
            if (percent) {
              setProgress(done, 100, "Packing the ZIP…");
            } else {
              setProgress(done, total, "Packing the ZIP…");
            }
          },
        },
        () => state.cancelled
      );

      if (state.closed) {
        state.running = false;
        return;
      }
      units.forEach((unit, index) => {
        if (expected[index] && view.stepEls && view.stepEls[index]) {
          markStep(index, `${expected[index]} files`, "ok");
        }
      });
      Files.downloadBlob(result.blob, result.filename);
      state.running = false;
      renderResult(result);
    } catch (err) {
      state.running = false;
      handleRunError(err);
    }
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }

  function handleRunError(err) {
    if (state.closed) return;
    if (err && err.cancelled) {
      renderError("Download cancelled", "No file was saved. Your options are still here.");
      return;
    }
    if (err && err.code === "TOO_LARGE") {
      renderError("That selection is too large", err.message);
      return;
    }
    renderError("Something stopped the download", err.message || String(err));
  }

  function renderResult(result) {
    if (state.closed) return;
    const panel = ensurePanel();
    const stale = panel.querySelectorAll(".pcd-body, .pcd-foot");
    stale.forEach((el) => el.remove());
    const content = body();

    const box = h("div", "pcd-result");
    const mark = h("div", "pcd-result-mark");
    mark.appendChild(svg(GLYPHS.check));
    box.appendChild(mark);
    box.appendChild(h("h3", null, "Saved to Downloads"));
    box.appendChild(h("p", null, result.filename));
    content.appendChild(box);

    const stats = h("div", "pcd-result-stats");
    const s = result.stats || {};
    if (s.pdfCount) {
      stats.appendChild(
        document.createTextNode(
          `${s.pdfCount} PDF${s.pdfCount === 1 ? "" : "s"} merged${s.pdfPages ? ` · ${s.pdfPages} pages` : ""}`
        )
      );
      stats.appendChild(document.createElement("br"));
    }
    stats.appendChild(
      document.createTextNode(
        `${s.files || 0} ${s.files === 1 ? "entry" : "entries"} · ${formatBytes(s.bytes || 0)}`
      )
    );
    if (s.originals) {
      stats.appendChild(document.createElement("br"));
      stats.appendChild(
        document.createTextNode(
          `${s.originals} original${s.originals === 1 ? "" : "s"} kept in Originals/`
        )
      );
    }
    if (s.fallback) {
      stats.appendChild(document.createElement("br"));
      stats.appendChild(
        document.createTextNode("No PDFs could be merged, so the files were kept as they are.")
      );
    }
    content.appendChild(stats);

    const failures = (s.failures || []).filter((f) => !f.soft);
    if (failures.length) {
      const details = h("details", "pcd-failures");
      details.appendChild(h("summary", null, `${failures.length} could not be saved`));
      const ul = document.createElement("ul");
      failures.slice(0, 30).forEach((failure) => {
        ul.appendChild(h("li", null, `${failure.label} - ${failure.reason}`));
      });
      details.appendChild(ul);
      content.appendChild(details);
    }

    const foot = footer();
    const actions = h("div", "pcd-actions");
    const again = h("button", "pcd-primary", "Download more");
    again.type = "button";
    again.addEventListener("click", renderOptions);
    const done = h("button", "pcd-secondary", "Done");
    done.type = "button";
    done.addEventListener("click", closePanel);
    actions.appendChild(again);
    actions.appendChild(done);
    foot.appendChild(actions);
  }

  /* ───────────── launcher ───────────── */

  function coursePageReady() {
    if (!/pesuacademy\.com$/i.test(location.hostname)) return false;
    return Boolean(
      document.querySelector("#CourseContentId") ||
        document.querySelector("#courselistunit a[onclick*='handleclassUnit']") ||
        document.querySelector("[onclick*='handleclasscoursecontentunit']")
    );
  }

  function makeLaunchButton() {
    const button = h("button");
    button.id = LAUNCH_ID;
    button.type = "button";
    button.setAttribute("aria-label", "Download course files");
    button.appendChild(svg(GLYPHS.download));
    button.appendChild(document.createTextNode("Download files"));
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openPanel();
    });
    return button;
  }

  function makeLaunchBar() {
    const bar = h("div");
    bar.id = LAUNCH_BAR_ID;
    bar.appendChild(makeLaunchButton());
    return bar;
  }

  function injectLauncher() {
    if (!coursePageReady()) {
      cleanupStaleTabs();
      return;
    }
    ensureStyles();

    const oldTab = document.getElementById(TAB_ID);
    if (oldTab) oldTab.remove();

    const anchor =
      document.getElementById("courselistunit") ||
      document.querySelector("#CourseContentId");
    if (!anchor || !anchor.parentNode) return;

    const existingBar = document.getElementById(LAUNCH_BAR_ID);
    if (existingBar) {
      if (existingBar.nextElementSibling !== anchor) {
        anchor.parentNode.insertBefore(existingBar, anchor);
      }
      return;
    }

    anchor.parentNode.insertBefore(makeLaunchBar(), anchor);
  }

  injectLauncher();

  let queued = 0;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = setTimeout(() => {
      queued = 0;
      injectLauncher();
    }, 500);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  setInterval(injectLauncher, 2500);
})();
