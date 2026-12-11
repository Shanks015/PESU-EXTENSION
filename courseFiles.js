// Course-file backend for PESU Academy.
//
// Discovery uses the student-side profile endpoints:
//   actionType=42  -> units for a course
//   actionType=43  -> classes in a unit
//   actionType=60  -> the resource page for one class + section
// The old /Academy/a/i/getCourse* endpoints are admin-only now, so if 42/43
// stop answering we fall back to reading the unit tabs and class rows straight
// from the page (the same approach PESUClaw uses).
(function () {
  "use strict";

  if (window.__pesuCourseFiles) return;
  window.__pesuCourseFiles = true;

  const API = "/Academy/s/studentProfilePESUAdmin";
  const SESSION_MESSAGE =
    "Your PESU Academy session has expired. Sign in again, then retry.";
  const MAX_BYTES = 420 * 1024 * 1024;

  const TYPES = [
    { id: "2", label: "Slides" },
    { id: "3", label: "Notes" },
    { id: "5", label: "Assignments" },
    { id: "6", label: "QB" },
    { id: "4", label: "QA" },
    { id: "7", label: "MCQs" },
    { id: "8", label: "References" },
  ];

  const DEFAULT_TYPE_IDS = {
    Slides: "2",
    Notes: "3",
    Assignments: "5",
    QB: "6",
    QA: "4",
    MCQs: "7",
    References: "8",
  };

  const TYPE_LABEL_BY_ID = {};
  TYPES.forEach((t) => {
    TYPE_LABEL_BY_ID[t.id] = t.label;
  });

  const CODE_RE = /\b([A-Z]{1,4}\d{2}[A-Z0-9]{3,})\b/;
  const BAD_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;
  const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function cleanText(value) {
    return String(value == null ? "" : value)
      .replace(/\s+/g, " ")
      .trim();
  }

  function cleanId(value) {
    return String(value == null ? "" : value)
      .replace(/\\/g, "")
      .replace(/^["']+|["']+$/g, "")
      .trim();
  }

  function sanitizeName(raw, fallback, maxLen) {
    let name = cleanText(raw)
      .replace(BAD_CHARS, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[.\s]+$/g, "");
    if (!name) name = fallback || "file";
    if (RESERVED.test(name)) name = "_" + name;
    const limit = maxLen || 80;
    if (name.length > limit) {
      name = name.slice(0, limit).replace(/[.\s]+$/g, "");
    }
    return name || fallback || "file";
  }

  function isLoginPage(text) {
    if (!text || typeof text !== "string") return false;
    return (
      /<input[^>]+type\s*=\s*["']?password/i.test(text) &&
      /(log\s*in|sign\s*in|password|academy)/i.test(text)
    );
  }

  function csrfToken() {
    const meta = document.querySelector(
      'meta[name="csrf-token"], meta[name="_csrf"], meta[name="csrf"]'
    );
    if (meta && meta.getAttribute("content")) return meta.getAttribute("content");
    const input = document.querySelector('input[name="_csrf"]');
    if (input && input.value) return input.value;
    return "";
  }

  async function fetchHtml(params) {
    const url = new URL(API, location.origin);
    Object.keys(params).forEach((key) => {
      if (params[key] !== undefined && params[key] !== null) {
        url.searchParams.set(key, String(params[key]));
      }
    });

    const headers = {};
    const token = csrfToken();
    if (token) headers["X-CSRF-Token"] = token;

    let response = await fetch(url.toString(), {
      credentials: "same-origin",
      redirect: "follow",
      headers,
    });
    // A stale _csrf header must not make a perfectly valid session look broken.
    if (response.status === 403 && headers["X-CSRF-Token"]) {
      response = await fetch(url.toString(), {
        credentials: "same-origin",
        redirect: "follow",
      });
    }
    if (!response.ok) throw new Error(`PESU returned HTTP ${response.status}`);
    const text = await response.text();
    if (isLoginPage(text)) throw new Error(SESSION_MESSAGE);
    return text;
  }

  function parseHtml(text) {
    return new DOMParser().parseFromString(String(text || ""), "text/html");
  }

  /* ───────────── discovery ───────────── */

  function parseUnits(html) {
    const doc = parseHtml(html);
    const units = [];
    const seen = new Set();

    doc.querySelectorAll('[onclick*="handleclassUnit"]').forEach((el) => {
      const match = (el.getAttribute("onclick") || "").match(
        /handleclassUnit\s*\(\s*['"]([^'"]+)['"]/
      );
      if (!match) return;
      const id = cleanId(match[1]);
      const name = cleanText(el.getAttribute("title") || el.textContent);
      if (!id || !name || seen.has(id)) return;
      seen.add(id);
      units.push({ id, name });
    });

    if (!units.length) {
      doc.querySelectorAll("option").forEach((option) => {
        const id = cleanId(option.getAttribute("value"));
        const name = cleanText(option.textContent);
        if (!id || !name || seen.has(id)) return;
        seen.add(id);
        units.push({ id, name });
      });
    }

    const subTypeInput = doc.querySelector("#subType, input[name='subType']");
    const subType = (subTypeInput && subTypeInput.value) || "3";
    return { units, subType };
  }

  function parseClasses(html) {
    const doc = parseHtml(html);
    const classes = [];
    const seen = new Set();
    const rowRe =
      /handleclasscoursecontentunit\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*(?:,\s*['"]?([^,'")]+)['"]?)?/;

    doc
      .querySelectorAll('tr[onclick], [onclick*="handleclasscoursecontentunit"]')
      .forEach((el) => {
        const match = (el.getAttribute("onclick") || "").match(rowRe);
        if (!match) return;
        const classId = cleanId(match[1]);
        const subjectId = cleanId(match[2]);
        const unitId = cleanId(match[3]);
        const classNo = cleanId(match[4] || "");
        const key = `${classId}|${classNo}`;
        if (!classId || seen.has(key)) return;
        seen.add(key);

        const row = el.closest("tr") || el;
        const titleEl = row.querySelector(".short-title");
        const name =
          cleanText(titleEl && titleEl.getAttribute("title")) ||
          cleanText(titleEl && titleEl.textContent) ||
          cleanText((row.querySelector("td") || {}).textContent) ||
          `Class ${classNo || classes.length + 1}`;

        classes.push({ id: classId, subjectId, unitId, classNo, name });
      });

    if (!classes.length) {
      doc.querySelectorAll("option").forEach((option) => {
        const id = cleanId(option.getAttribute("value"));
        const name = cleanText(option.textContent);
        if (!id || id.length < 16 || !name || seen.has(id)) return;
        seen.add(id);
        classes.push({ id, subjectId: "", unitId: "", classNo: "", name });
      });
    }

    return classes;
  }

  function readCourseIdFromUrl() {
    let url;
    try {
      url = new URL(location.href);
    } catch {
      return "";
    }
    const keys = ["courseId", "courseid", "selectedData", "courseContentId"];
    for (const key of keys) {
      const value = cleanId(url.searchParams.get(key));
      if (value) return value;
    }
    return "";
  }

  function readCourseIdFromPage() {
    const selectors = [
      "[data-course-id]",
      "[data-courseid]",
      "#courseId",
      "#courseid",
      'input[name="courseId"]',
      'input[name="courseid"]',
      'input[name="selectedData"]',
    ];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (!el) continue;
      const value = cleanId(
        el.getAttribute("data-course-id") ||
          el.getAttribute("data-courseid") ||
          el.getAttribute("value") ||
          el.textContent
      );
      if (value) return value;
    }
    return "";
  }

  function parseDomClassLinks(root, unitId) {
    const classes = [];
    const seen = new Set();
    const rowRe =
      /handleclasscoursecontentunit\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*(?:,\s*['"]?([^,'")]+)['"]?)?/;

    (root || document)
      .querySelectorAll('[onclick*="handleclasscoursecontentunit"]')
      .forEach((el) => {
        const match = (el.getAttribute("onclick") || "").match(rowRe);
        if (!match) return;
        const classId = cleanId(match[1]);
        const subjectId = cleanId(match[2]);
        const rowUnitId = cleanId(match[3]);
        const classNo = cleanId(match[4] || "");
        if (unitId && rowUnitId && rowUnitId !== unitId) return;
        const key = `${classId}|${classNo}`;
        if (!classId || seen.has(key)) return;
        seen.add(key);

        const row = el.closest("tr") || el;
        const titleEl = row.querySelector(".short-title");
        const name =
          cleanText(titleEl && titleEl.getAttribute("title")) ||
          cleanText(titleEl && titleEl.textContent) ||
          cleanText((row.querySelector("td") || {}).textContent) ||
          `Class ${classNo || classes.length + 1}`;

        classes.push({ id: classId, subjectId, unitId: rowUnitId, classNo, name });
      });
    return classes;
  }

  function domUnitAnchors() {
    return Array.from(
      document.querySelectorAll(
        '#courselistunit li a[onclick*="handleclassUnit"], a[onclick*="handleclassUnit"]'
      )
    ).filter((anchor) => !anchor.closest("#pcd-tab"));
  }

  function domUnits() {
    const units = [];
    const seen = new Set();
    domUnitAnchors().forEach((anchor) => {
      const match = (anchor.getAttribute("onclick") || "").match(
        /handleclassUnit\s*\(\s*['"]([^'"]+)['"]/
      );
      if (!match) return;
      const id = cleanId(match[1]);
      if (!id || seen.has(id)) return;
      seen.add(id);
      units.push({
        id,
        name:
          cleanText(anchor.getAttribute("title")) ||
          cleanText(anchor.textContent) ||
          id,
      });
    });
    return units;
  }

  function activeUnitId() {
    const active = document.querySelector("#courselistunit li.active a");
    if (!active) return "";
    const match = (active.getAttribute("onclick") || "").match(
      /handleclassUnit\s*\(\s*['"]([^'"]+)['"]/
    );
    return match ? cleanId(match[1]) : "";
  }

  function readDomCourse() {
    const classes = parseDomClassLinks(document);
    return {
      units: domUnits(),
      classes,
      subjectId: (classes.find((c) => c.subjectId) || {}).subjectId || "",
      activeUnitId: activeUnitId(),
    };
  }

  async function discoverCourse() {
    const dom = readDomCourse();
    let courseId =
      dom.subjectId || readCourseIdFromUrl() || readCourseIdFromPage();
    let units = [];
    let subType = "3";
    let source = "dom";

    if (courseId) {
      try {
        const text = await fetchHtml({
          controllerMode: "6403",
          actionType: "42",
          id: courseId,
          menuId: "5",
        });
        const parsed = parseUnits(text);
        if (parsed.units.length) {
          units = parsed.units;
          subType = parsed.subType || subType;
          source = "api";
        }
      } catch (err) {
        // Fall through to the DOM list; 42 is the fast path, not the only one.
        console.warn("[PESU course files] Unit lookup failed", err);
      }
    }

    if (!units.length) units = dom.units;
    if (!units.length) {
      const firstClass = dom.classes[0];
      units = [
        {
          id: (firstClass && firstClass.unitId) || "",
          name: "Course content",
          synthetic: true,
        },
      ];
    }

    if (!courseId) {
      courseId = (dom.classes.find((c) => c.subjectId) || {}).subjectId || "";
    }

    return { courseId, subjectId: dom.subjectId || courseId, subType, units, source };
  }

  async function collectDomClassesForUnit(unit) {
    if (!unit || !unit.id) return parseDomClassLinks(document);
    const direct = parseDomClassLinks(document, unit.id);
    if (direct.length && activeUnitId() === unit.id) return direct;

    const anchors = domUnitAnchors();
    const target = anchors.find((anchor) => {
      const match = (anchor.getAttribute("onclick") || "").match(
        /handleclassUnit\s*\(\s*['"]([^'"]+)['"]/
      );
      return match && cleanId(match[1]) === unit.id;
    });
    if (!target) return direct;

    const original = document.querySelector("#courselistunit li.active a");
    try {
      target.click();
      for (let attempt = 0; attempt < 80; attempt++) {
        if (activeUnitId() === unit.id || parseDomClassLinks(document, unit.id).length) {
          const rows = parseDomClassLinks(document, unit.id);
          if (rows.length) return rows;
        }
        await sleep(100);
      }
      return parseDomClassLinks(document, unit.id);
    } finally {
      if (original && original !== target) {
        try {
          original.click();
          await sleep(150);
        } catch {
          /* the page can restore itself */
        }
      }
    }
  }

  async function classesForUnit(ctx, unit) {
    if (ctx.courseId && unit.id && !unit.synthetic) {
      try {
        const text = await fetchHtml({
          controllerMode: "6403",
          actionType: "43",
          coursecontentid: unit.id,
          selectedData: ctx.courseId,
          subType: ctx.subType || "3",
          menuId: "5",
        });
        const classes = parseClasses(text);
        if (classes.length) return classes;
      } catch (err) {
        console.warn("[PESU course files] Class lookup failed", err);
      }
    }
    return collectDomClassesForUnit(unit);
  }

  /* ───────────── resource links ───────────── */

  function pageTypeMap() {
    const map = Object.assign({}, DEFAULT_TYPE_IDS);
    const aliases = [
      [/^slides?$/i, "Slides"],
      [/^notes?$/i, "Notes"],
      [/^assignments?$/i, "Assignments"],
      [/^(question\s*bank|qb)$/i, "QB"],
      [/^(q\s*&\s*a|q\s*a|questions?\s*(and|&)\s*answers?)$/i, "QA"],
      [/^(mcqs?|multiple\s*choice.*)$/i, "MCQs"],
      [/^references?$/i, "References"],
    ];

    const candidates = document.querySelectorAll(
      "a, button, li, h1, h2, h3, h4, h5, h6, [role='tab'], .nav-link"
    );
    candidates.forEach((el) => {
      const text = cleanText(el.textContent);
      if (!text || text.length > 28) return;
      let label = "";
      for (const [re, name] of aliases) {
        if (re.test(text)) {
          label = name;
          break;
        }
      }
      if (!label) return;

      const blob = [
        el.getAttribute("onclick"),
        el.getAttribute("data-type"),
        el.getAttribute("data-id"),
        el.getAttribute("data-content-type"),
        el.getAttribute("value"),
        el.id,
      ]
        .filter(Boolean)
        .join(" ");
      const match =
        blob.match(/(?:handle\w*|content\w*)\s*\([^)]*?['"](\d)['"]/) ||
        blob.match(/(?:data-type|data-id|data-content-type|contenttype)\s*=\s*["']?(\d)/i);
      if (match && /^[2-8]$/.test(match[1])) map[label] = match[1];
    });

    return map;
  }

  function absoluteUrl(raw) {
    const value = String(raw || "").trim();
    if (!value || /^javascript:/i.test(value)) return "";
    try {
      const url = new URL(value, location.origin);
      if (url.protocol !== "https:" && url.protocol !== "http:") return "";
      return url.href;
    } catch {
      return "";
    }
  }

  function isMediaUrl(url) {
    return /\.(mp4|m4v|webm|mov|mkv|mp3|m4a|wav|m3u8)(\?|#|$)/i.test(url);
  }

  function isFileUrl(url) {
    return /referenceMeterials|downloadcoursedoc|downloadslidecoursedoc|files\.pesuacademy\.com/i.test(
      url
    );
  }

  function elementTitle(el, cls) {
    const own =
      cleanText(el.getAttribute("title")) ||
      cleanText(el.textContent) ||
      cleanText(el.getAttribute("aria-label"));
    if (own && !/^(download|view|open|click here|here)$/i.test(own)) return own;
    const row = el.closest("tr");
    if (row) {
      const cell = row.querySelector("td, .short-title");
      if (cell) {
        const text = cleanText(cell.getAttribute("title") || cell.textContent);
        if (text) return text;
      }
    }
    return cls.name || "Course file";
  }

  function parseLinks(html, cls, typeId) {
    if (isLoginPage(html)) throw new Error(SESSION_MESSAGE);
    const doc = parseHtml(html);
    const items = [];
    const media = [];
    const seen = new Set();
    const typeLabel = TYPE_LABEL_BY_ID[typeId] || "Files";

    const add = (rawUrl, el) => {
      const url = absoluteUrl(rawUrl);
      if (!url || !isFileUrl(url) || seen.has(url)) return;
      seen.add(url);
      const title = elementTitle(el, cls);
      if (isMediaUrl(url)) {
        media.push({ title, url });
        return;
      }
      items.push({
        url,
        title,
        classId: cls.id,
        className: cls.name,
        classNo: cls.classNo,
        subjectId: cls.subjectId,
        unitId: cls.unitId,
        typeId,
        typeLabel,
      });
    };

    doc.querySelectorAll("[onclick], a[href], iframe[src]").forEach((el) => {
      const onclick = el.getAttribute("onclick") || "";
      const href = el.getAttribute("href") || "";
      const src = el.getAttribute("src") || "";

      const studentDoc = onclick.match(/downloadcoursedocforstudent\s*\(\s*['"]([^'"]+)['"]/);
      if (studentDoc) {
        add(`/Academy/s/referenceMeterials/downloadcoursedoc/${studentDoc[1]}`, el);
        return;
      }

      const legacyDoc = onclick.match(/downloadcoursedoc\s*\(\s*['"]([^'"]+)['"]/);
      if (legacyDoc) {
        add(`/Academy/s/referenceMeterials/downloadcoursedoc/${legacyDoc[1]}`, el);
        return;
      }

      if (onclick.includes("downloadslidecoursedoc")) {
        const frame = onclick.match(/loadIframe\s*\(\s*['"]([^'"]+)['"]/);
        if (frame) {
          add(frame[1].split("#")[0], el);
          return;
        }
      }

      if (href) add(href.split("#")[0], el);
      if (src) add(src.split("#")[0], el);
    });

    return { items, media };
  }

  /* ───────────── scan ───────────── */

  async function scanSelection(ctx, units, labels, callbacks, shouldCancel) {
    const hooks = callbacks || {};
    const typeMap = pageTypeMap();
    const typeIds = [];
    labels.forEach((label) => {
      const id = typeMap[label] || DEFAULT_TYPE_IDS[label];
      if (id && typeIds.indexOf(id) === -1) typeIds.push(id);
    });

    const prepared = [];
    const failures = [];

    for (let i = 0; i < units.length; i++) {
      if (shouldCancel && shouldCancel()) throw cancelledError();
      const unit = units[i];
      if (hooks.onUnit) hooks.onUnit({ unit, index: i, count: units.length });
      try {
        const classes = await classesForUnit(ctx, unit);
        prepared.push({ unit, classes, groups: [], failures: [] });
        if (!classes.length) {
          prepared[prepared.length - 1].failures.push({
            label: unit.name,
            reason: "No classes found in this unit",
          });
        }
      } catch (err) {
        failures.push({ label: unit.name, reason: err.message || String(err) });
      }
    }

    let totalRequests = 0;
    prepared.forEach((entry) => {
      totalRequests += entry.classes.length * typeIds.length;
    });

    let done = 0;
    let found = 0;
    for (const entry of prepared) {
      const seenUrls = new Set();
      const byType = new Map();
      typeIds.forEach((id) => byType.set(id, []));

      for (const cls of entry.classes) {
        for (const typeId of typeIds) {
          if (shouldCancel && shouldCancel()) throw cancelledError();
          if (hooks.onRequest) {
            hooks.onRequest({
              unit: entry.unit,
              className: cls.name,
              typeLabel: TYPE_LABEL_BY_ID[typeId] || "",
              done,
              total: totalRequests,
              found,
            });
          }

          try {
            const text = await fetchHtml({
              controllerMode: "6403",
              actionType: "60",
              selectedData: cls.subjectId || ctx.subjectId || ctx.courseId,
              id: typeId,
              unitid: cls.id,
            });
            const parsed = parseLinks(text, cls, typeId);
            parsed.items.forEach((item) => {
              if (seenUrls.has(item.url)) return;
              seenUrls.add(item.url);
              byType.get(typeId).push(item);
              found++;
            });
            parsed.media.forEach((item) => {
              entry.failures.push({
                label: `${cls.name} · ${item.title}`,
                reason: "Video/media link skipped",
                soft: true,
              });
            });
          } catch (err) {
            if ((err.message || "").indexOf("session has expired") >= 0) throw err;
            entry.failures.push({
              label: `${cls.name} · ${TYPE_LABEL_BY_ID[typeId] || typeId}`,
              reason: err.message || String(err),
            });
          }

          done++;
          await sleep(170);
        }
      }

      entry.groups = typeIds.map((id) => ({
        typeId: id,
        typeLabel: TYPE_LABEL_BY_ID[id] || id,
        items: byType.get(id) || [],
      }));
    }

    return { units: prepared, failures, typeIds, totalRequests };
  }

  function cancelledError() {
    const err = new Error("Download cancelled");
    err.cancelled = true;
    return err;
  }

  function isFatal(err) {
    return Boolean(
      err &&
        (err.cancelled ||
          err.code === "TOO_LARGE" ||
          /session has expired/i.test(err.message || ""))
    );
  }

  /* ───────────── file helpers ───────────── */

  function sendMessage(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const error = chrome.runtime.lastError;
          resolve(error ? { ok: false, error: error.message } : response || { ok: false });
        });
      } catch (err) {
        resolve({ ok: false, error: err.message || String(err) });
      }
    });
  }

  async function ensureLibs() {
    if (window.PDFLib && window.JSZip) return;
    const response = await sendMessage({ action: "ENSURE_PACK_LIBS" });
    if (!response.ok) {
      throw new Error(response.error || "Could not load the PDF/ZIP helpers");
    }
    for (let i = 0; i < 40 && (!window.PDFLib || !window.JSZip); i++) {
      await sleep(50);
    }
    if (!window.PDFLib || !window.JSZip) {
      throw new Error("The PDF/ZIP helpers did not finish loading. Reload the page and retry.");
    }
  }

  function headerText(bytes, limit) {
    try {
      return new TextDecoder("latin1").decode(
        new Uint8Array(bytes, 0, Math.min(limit || 4096, bytes.byteLength))
      );
    } catch {
      return "";
    }
  }

  function dispositionFilename(disposition) {
    if (!disposition) return "";
    const star = disposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (star) {
      try {
        return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
      } catch {
        return star[1].trim();
      }
    }
    const plain = disposition.match(/filename\s*=\s*"?([^";]+)"?/i);
    return plain ? plain[1].trim() : "";
  }

  function extensionOf(name) {
    const match = String(name || "").match(/\.([A-Za-z0-9]{1,7})$/);
    return match ? "." + match[1].toLowerCase() : "";
  }

  const KNOWN_EXTENSIONS = [
    ".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".csv",
    ".txt", ".rtf", ".odt", ".odp", ".ods", ".epub", ".png", ".jpg",
    ".jpeg", ".gif", ".webp", ".svg", ".zip", ".rar", ".7z", ".py",
    ".java", ".c", ".cpp", ".js", ".html", ".json", ".xml", ".md",
    ".ipynb", ".sql", ".mp4", ".mp3",
  ];

  function detectFile(bytes, disposition, title, contentType) {
    // Office/EPUB markers sit after the ZIP local headers, not always in the
    // first block, so give the signature scan a little room.
    const header = headerText(bytes, 32768);
    const bytesView = new Uint8Array(bytes);
    const mime = String(contentType || "").toLowerCase();

    const isPdf =
      bytesView.length >= 4 &&
      bytesView[0] === 0x25 &&
      bytesView[1] === 0x50 &&
      bytesView[2] === 0x44 &&
      bytesView[3] === 0x46;

    if (/html/i.test(mime) && !isPdf) {
      if (isLoginPage(header)) throw new Error(SESSION_MESSAGE);
      throw new Error("The server returned a page instead of a file");
    }
    if (isPdf) return { ext: ".pdf", isPdf: true, isMedia: false };

    const dispositionName = dispositionFilename(disposition);
    const hintedExt =
      (KNOWN_EXTENSIONS.indexOf(extensionOf(dispositionName)) >= 0 &&
        extensionOf(dispositionName)) ||
      (KNOWN_EXTENSIONS.indexOf(extensionOf(title)) >= 0 && extensionOf(title)) ||
      "";

    if (bytesView[0] === 0x50 && bytesView[1] === 0x4b) {
      if (header.indexOf("word/document.xml") >= 0) return { ext: ".docx", isPdf: false };
      if (header.indexOf("ppt/presentation.xml") >= 0) return { ext: ".pptx", isPdf: false };
      if (header.indexOf("xl/workbook.xml") >= 0) return { ext: ".xlsx", isPdf: false };
      if (header.indexOf("application/epub+zip") >= 0) return { ext: ".epub", isPdf: false };
      if (header.indexOf("application/vnd.oasis.opendocument.text") >= 0)
        return { ext: ".odt", isPdf: false };
      if (header.indexOf("application/vnd.oasis.opendocument.presentation") >= 0)
        return { ext: ".odp", isPdf: false };
      if (header.indexOf("application/vnd.oasis.opendocument.spreadsheet") >= 0)
        return { ext: ".ods", isPdf: false };
      return { ext: hintedExt || ".zip", isPdf: false };
    }

    if (
      bytesView[0] === 0xd0 &&
      bytesView[1] === 0xcf &&
      bytesView[2] === 0x11 &&
      bytesView[3] === 0xe0
    ) {
      const wide = new TextDecoder("utf-16le").decode(
        new Uint8Array(bytes, 0, Math.min(8192, bytes.byteLength - (bytes.byteLength % 2)))
      );
      if (wide.indexOf("PowerPoint Document") >= 0) return { ext: ".ppt", isPdf: false };
      if (wide.indexOf("WordDocument") >= 0) return { ext: ".doc", isPdf: false };
      if (wide.indexOf("Workbook") >= 0) return { ext: ".xls", isPdf: false };
      return { ext: hintedExt || ".doc", isPdf: false };
    }

    if (bytesView[0] === 0x89 && header.slice(1, 4) === "PNG") return { ext: ".png", isPdf: false };
    if (bytesView[0] === 0xff && bytesView[1] === 0xd8) return { ext: ".jpg", isPdf: false };
    if (header.indexOf("GIF87a") === 0 || header.indexOf("GIF89a") === 0)
      return { ext: ".gif", isPdf: false };
    if (header.indexOf("WEBP") >= 0) return { ext: ".webp", isPdf: false };
    if (headerText(bytes, 12).indexOf("ftyp") >= 0) return { ext: ".mp4", isPdf: false, isMedia: true };
    if (bytesView[0] === 0x1a && bytesView[1] === 0x45 && bytesView[2] === 0xdf && bytesView[3] === 0xa3)
      return { ext: ".webm", isPdf: false, isMedia: true };
    if (header.indexOf("ID3") === 0 || (bytesView[0] === 0xff && bytesView[1] === 0xfb))
      return { ext: ".mp3", isPdf: false, isMedia: true };

    if (/^text\/plain/i.test(mime)) return { ext: hintedExt || ".txt", isPdf: false };
    if (/^application\/json/i.test(mime)) return { ext: hintedExt || ".json", isPdf: false };
    if (/^image\//i.test(mime)) return { ext: hintedExt || ".img", isPdf: false };
    if (hintedExt) return { ext: hintedExt, isPdf: false };

    return { ext: ".bin", isPdf: false };
  }

  async function directFetchBytes(url) {
    const response = await fetch(url, {
      credentials: "same-origin",
      redirect: "follow",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    return {
      bytes,
      contentType: response.headers.get("Content-Type") || "",
      disposition: response.headers.get("Content-Disposition") || "",
    };
  }

  async function fetchFileBytes(item) {
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await directFetchBytes(item.url);
      } catch (err) {
        lastError = err;
        if (attempt === 0) await sleep(250);
      }
    }

    const fallback = await sendMessage({ action: "FETCH_COURSE_FILE", url: item.url });
    if (fallback && fallback.ok) {
      return {
        bytes: new Uint8Array(fallback.data).buffer,
        contentType: fallback.contentType || "",
        disposition: fallback.contentDisposition || "",
      };
    }
    if (fallback && fallback.error === "FILE_TOO_LARGE") {
      throw new Error("That file is too large to fetch through the extension fallback");
    }
    throw lastError || new Error("Could not fetch that file");
  }

  function fileNameFor(number, title, ext) {
    let base = sanitizeName(title, "file", 70);
    const titleExt = extensionOf(base);
    if (titleExt && titleExt.toLowerCase() === String(ext).toLowerCase()) {
      base = base.slice(0, -titleExt.length).replace(/[.\s]+$/g, "");
    }
    return `${String(number).padStart(2, "0")}_${base || "file"}${ext}`;
  }

  function unitNumber(unit, index) {
    const match = cleanText(unit && unit.name).match(/\bunit\s*([0-9]+)\b/i);
    return match ? Number(match[1]) : index + 1;
  }

  function unitFolderName(unit, index) {
    const number = unitNumber(unit, index);
    let label = cleanText(unit && unit.name)
      .replace(/^unit\s*[0-9]+\s*[:.\-–]?\s*/i, "")
      .trim();
    if (!label) return `Unit_${number}`;
    label = sanitizeName(label, "", 48);
    return label ? `Unit_${number}_${label}` : `Unit_${number}`;
  }

  function courseParts() {
    const sources = [
      document.title,
      ...Array.from(document.querySelectorAll("h1, h2, .page-title, .course-title, .breadcrumb"))
        .slice(0, 8)
        .map((el) => el.textContent),
    ];
    let name = "";
    let code = "";
    for (const source of sources) {
      const text = cleanText(source);
      const match = text.match(CODE_RE);
      if (!match) continue;
      code = match[1].toUpperCase();
      name = text
        .replace(/[|·•]+.*$/, "")
        .replace(/\s*[-–—]\s*(pesu\s*academy|pesuacademy).*$/i, "")
        .replace(CODE_RE, "")
        .replace(/^\s*[-–—:|]\s*|\s*[-–—:|]\s*$/g, "")
        .trim();
      break;
    }
    return {
      code: code || "PESU",
      title: name || "Course",
    };
  }

  function makeZipPath(unit, index, typeLabel, file) {
    return `${unitFolderName(unit, index)}/${sanitizeName(typeLabel, "Files", 24)}/${file}`;
  }

  function uniquePath(path, used) {
    if (!used.has(path)) {
      used.add(path);
      return path;
    }
    const dot = path.lastIndexOf(".");
    const stem = dot > 0 ? path.slice(0, dot) : path;
    const ext = dot > 0 ? path.slice(dot) : "";
    let n = 2;
    let next = `${stem} (${n})${ext}`;
    while (used.has(next)) {
      n++;
      next = `${stem} (${n})${ext}`;
    }
    used.add(next);
    return next;
  }

  /* ───────────── packaging ───────────── */

  async function buildOutput(ctx, scan, mode, hooks, shouldCancel) {
    const cb = hooks || {};
    await ensureLibs();
    const PDFDocument = window.PDFLib.PDFDocument;
    const JSZip = window.JSZip;

    const zip = new JSZip();
    const usedPaths = new Set();
    const failures = [];
    (scan.failures || []).forEach((failure) => failures.push(failure));
    (scan.units || []).forEach((entry) => {
      (entry.failures || []).forEach((failure) => failures.push(failure));
    });
    const originals = [];
    const originalMeta = [];
    const zipEntries = [];

    let fetchDone = 0;
    let fetchedBytes = 0;
    let pdfCount = 0;
    let pdfPages = 0;

    const allItems = [];
    scan.units.forEach((entry) => {
      entry.groups.forEach((group) => {
        group.items.forEach((item) => {
          allItems.push({ unit: entry.unit, group, item });
        });
      });
    });

    const total = allItems.length;
    const tooLarge = () => {
      const err = new Error(
        `This selection is larger than ${Math.round(MAX_BYTES / (1024 * 1024))} MB. Pick fewer units or files.`
      );
      err.code = "TOO_LARGE";
      return err;
    };

    const track = (bytes) => {
      fetchedBytes += bytes.byteLength;
      if (fetchedBytes > MAX_BYTES) throw tooLarge();
    };

    const originalsAdd = (unit, index, group, title, bytes, ext) => {
      const name = uniquePath(
        `Originals/${unitFolderName(unit, index)}/${sanitizeName(group.typeLabel, "Files", 24)}/${sanitizeName(title, "file", 70)}${ext}`,
        usedPaths
      );
      zip.file(name, bytes);
      originals.push(name);
      originalMeta.push({ path: name, unit, index, group, title, ext });
      zipEntries.push(name);
    };

    // When a merge selection contained no usable PDFs, rebuild the already
    // downloaded originals as the normal as-is folder layout instead of
    // fetching every file a second time.
    const rebuildAsIs = async () => {
      const rebuilt = new JSZip();
      const rebuiltUsed = new Set();
      const counters = new Map();
      for (const meta of originalMeta) {
        const key = `${meta.index}:${meta.group.typeId}`;
        const number = (counters.get(key) || 0) + 1;
        counters.set(key, number);
        const bytes = await zip.file(meta.path).async("uint8array");
        const path = uniquePath(
          makeZipPath(
            meta.unit,
            meta.index,
            meta.group.typeLabel,
            fileNameFor(number, meta.title, meta.ext)
          ),
          rebuiltUsed
        );
        rebuilt.file(path, bytes);
      }
      const blob = await rebuilt.generateAsync({ type: "blob", compression: "STORE" });
      const part = courseParts();
      return {
        blob,
        filename: `PESU_${sanitizeName(part.code, "Course", 28)}_files.zip`,
        stats: {
          pdfCount: 0,
          pdfPages: 0,
          files: originalMeta.length,
          bytes: blob.size,
          failures,
          originals: originalMeta.length,
          fallback: true,
        },
      };
    };

    if (mode === "asis") {
      for (let i = 0; i < scan.units.length; i++) {
        const entry = scan.units[i];
        for (const group of entry.groups) {
          let number = 0;
          for (const item of group.items) {
            if (shouldCancel && shouldCancel()) throw cancelledError();
            number++;
            try {
              const file = await fetchFileBytes(item);
              track(file.bytes);
              const detected = detectFile(file.bytes, file.disposition, item.title, file.contentType);
              const path = uniquePath(
                makeZipPath(entry.unit, i, group.typeLabel, fileNameFor(number, item.title, detected.ext)),
                usedPaths
              );
              zip.file(path, file.bytes);
              zipEntries.push(path);
              if (detected.isPdf) pdfCount++;
            } catch (err) {
              if (isFatal(err)) throw err;
              failures.push({ label: `${item.className} · ${item.title}`, reason: err.message || String(err) });
            }
            fetchDone++;
            if (cb.onFile) {
              cb.onFile({
                done: fetchDone,
                total,
                item,
                unit: entry.unit,
                bytesSoFar: fetchedBytes,
              });
            }
            await sleep(90);
          }
        }
      }
    } else {
      const singleDoc =
        mode === "single" ? await PDFDocument.create() : null;
      const docs = new Map();

      for (let i = 0; i < scan.units.length; i++) {
        const entry = scan.units[i];
        for (const group of entry.groups) {
          if (mode === "byUnitType") {
            docs.set(`${i}:${group.typeId}`, await PDFDocument.create());
          }

          for (const item of group.items) {
            if (shouldCancel && shouldCancel()) throw cancelledError();
            try {
              const file = await fetchFileBytes(item);
              track(file.bytes);
              const detected = detectFile(file.bytes, file.disposition, item.title, file.contentType);

              if (!detected.isPdf) {
                originalsAdd(entry.unit, i, group, item.title, file.bytes, detected.ext);
                fetchDone++;
                if (cb.onFile) {
                  cb.onFile({ done: fetchDone, total, item, unit: entry.unit, bytesSoFar: fetchedBytes });
                }
                continue;
              }

              const target = singleDoc || docs.get(`${i}:${group.typeId}`);
              try {
                const source = await PDFDocument.load(file.bytes, {
                  ignoreEncryption: true,
                  updateMetadata: false,
                });
                const pages = await target.copyPages(source, source.getPageIndices());
                pages.forEach((page) => target.addPage(page));
                pdfCount++;
                pdfPages += pages.length;
              } catch (mergeError) {
                originalsAdd(entry.unit, i, group, item.title, file.bytes, ".pdf");
                failures.push({
                  label: `${item.className} · ${item.title}`,
                  reason: "Could not merge this PDF; kept the original",
                });
              }
            } catch (err) {
              if (isFatal(err)) throw err;
              failures.push({ label: `${item.className} · ${item.title}`, reason: err.message || String(err) });
            }
            fetchDone++;
            if (cb.onFile) {
              cb.onFile({ done: fetchDone, total, item, unit: entry.unit, bytesSoFar: fetchedBytes });
            }
            await sleep(90);
          }

          if (mode === "byUnitType") {
            const doc = docs.get(`${i}:${group.typeId}`);
            if (doc && doc.getPageCount() > 0) {
              const bytes = await doc.save();
              const folder = unitFolderName(entry.unit, i);
              const name = `Unit_${unitNumber(entry.unit, i)}_${sanitizeName(group.typeLabel, "Files", 24)}.pdf`;
              const path = uniquePath(`${folder}/${name}`, usedPaths);
              zip.file(path, bytes);
              zipEntries.push(path);
            }
            docs.delete(`${i}:${group.typeId}`);
          }
        }
      }

      if (singleDoc && singleDoc.getPageCount() > 0) {
        const bytes = await singleDoc.save();
        const part = courseParts();
        const base = `PESU_${sanitizeName(part.code, "Course", 28)}`;
        if (!originals.length) {
          const blob = new Blob([bytes], { type: "application/pdf" });
          return {
            blob,
            filename: `${base}_complete.pdf`,
            stats: {
              pdfCount,
              pdfPages,
              files: pdfCount,
              bytes: bytes.byteLength,
              failures,
              originals: 0,
            },
          };
        }
        zip.file(`${base}_complete.pdf`, bytes);
        zipEntries.push(`${base}_complete.pdf`);
      }
    }

    const pdfEntries = zipEntries.filter(
      (p) => /\.pdf$/i.test(p) && !/^Originals\//i.test(p)
    );
    if ((mode === "byUnitType" || mode === "single") && pdfEntries.length === 0) {
      return rebuildAsIs();
    }

    if (!zipEntries.length) {
      throw new Error("No files could be downloaded, so nothing was saved. Check the failures and retry.");
    }

    if (zipEntries.length === 1 && pdfEntries.length === 1 && !originals.length) {
      const entry = zipEntries[0];
      const file = zip.file(entry);
      const bytes = await file.async("uint8array");
      const part = courseParts();
      return {
        blob: new Blob([bytes], { type: "application/pdf" }),
        filename: `PESU_${sanitizeName(part.code, "Course", 28)}_${entry.split("/").pop()}`,
        stats: {
          pdfCount,
          pdfPages,
          files: 1,
          bytes: bytes.byteLength,
          failures,
          originals: 0,
        },
      };
    }

    if (cb.onPack) {
      cb.onPack({ done: 0, total: zipEntries.length });
    }
    const blob = await zip.generateAsync(
      { type: "blob", compression: "STORE" },
      (meta) => {
        if (cb.onPack) cb.onPack({ done: meta.percent, total: 100, percent: true });
      }
    );

    const part = courseParts();
    const suffix =
      mode === "byUnitType" ? "merged_by_unit" : mode === "single" ? "complete" : "files";
    return {
      blob,
      filename: `PESU_${sanitizeName(part.code, "Course", 28)}_${suffix}.zip`,
      stats: {
        pdfCount,
        pdfPages,
        files: zipEntries.length,
        bytes: blob.size,
        failures,
        originals: originals.length,
      },
    };
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  window.PesuCourseFiles = {
    TYPES,
    discoverCourse,
    scanSelection,
    buildOutput,
    downloadBlob,
    ensureLibs,
    detectFile,
    sanitizeName,
    courseParts,
    _internals: {
      parseUnits,
      parseClasses,
      parseLinks,
      parseDomClassLinks,
      pageTypeMap,
      detectFile,
      sanitizeName,
      fileNameFor,
      unitFolderName,
      courseParts,
      dispositionFilename,
      absoluteUrl,
    },
  };
})();
