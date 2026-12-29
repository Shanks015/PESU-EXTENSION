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
    { id: "7", label: "QA" },
    { id: "8", label: "MCQs" },
    { id: "9", label: "References" },
  ];

  const DEFAULT_TYPE_IDS = {
    Slides: "2",
    Notes: "3",
    Assignments: "5",
    QB: "6",
    QA: "7",
    MCQs: "8",
    References: "9",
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
    const domSubType = (document.querySelector("#subType, input[name='subType']") || {}).value;
    let units = [];
    let subType = cleanId(domSubType) || "3";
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
        el.getAttribute("data-url"),
        el.getAttribute("data-type"),
        el.getAttribute("data-id"),
        el.getAttribute("data-content-type"),
        el.getAttribute("value"),
        el.id,
      ]
        .filter(Boolean)
        .join(" ");
      const match =
        blob.match(/6403\/60\/(\d+)/) ||
        blob.match(/contentType[_-]?(\d+)/i) ||
        blob.match(/(?:handle\w*|content\w*)\s*\([^)]*?['"](\d+)['"]/) ||
        blob.match(/(?:data-type|data-id|data-content-type)\s*=\s*["']?(\d+)/i);
      if (match && /^[2-9]$/.test(match[1])) map[label] = match[1];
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

  function parseMcqQuestions(doc) {
    const mcqRoot = doc.getElementById("courseMaterialMCQs");
    if (!mcqRoot) return [];
    const sets = Array.from(mcqRoot.querySelectorAll(".qstn-elem-set"));
    const questions = [];

    sets.forEach((qEl, idx) => {
      const serial = cleanText((qEl.querySelector(".qstn-serial") || {}).textContent) || `${idx + 1})`;
      const contentEl = qEl.querySelector(".qstn-content");
      const question = cleanText(contentEl ? contentEl.textContent : "");
      if (!question) return;

      const options = [];
      let sib = qEl.nextElementSibling;
      while (sib && !sib.classList.contains("qstn-elem-set")) {
        const labels = sib.querySelectorAll("label");
        labels.forEach((lbl) => {
          const inp = lbl.querySelector('input[type="radio"], input[type="checkbox"]');
          if (!inp) return;
          const clone = lbl.cloneNode(true);
          clone.querySelectorAll("input").forEach((n) => n.remove());
          const optText = cleanText(clone.textContent);
          if (!optText) return;
          const isCorrect = /^true$/i.test(String(inp.getAttribute("value") || "").trim());
          options.push({ text: optText, correct: isCorrect });
        });
        sib = sib.nextElementSibling;
      }

      questions.push({ serial, question, options });
    });

    return questions;
  }

  function mcqFingerprint(questions) {
    const joined = questions
      .map((q) => q.question.toLowerCase())
      .sort()
      .join("\n");
    let hash = 2166136261;
    for (let i = 0; i < joined.length; i++) {
      hash ^= joined.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `${questions.length}_${(hash >>> 0).toString(36)}`;
  }

  function isIgnoredLinkHost(url) {
    return /cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|bootstrapcdn\.com|code\.jquery\.com/i.test(
      url
    );
  }

  function parseLinks(html, cls, typeId, labelOverride, unit) {
    if (typeId === "1" || typeId === "10") return { items: [], media: [], links: [] };
    if (isLoginPage(html)) throw new Error(SESSION_MESSAGE);
    const doc = parseHtml(html);
    const items = [];
    const media = [];
    const links = [];
    const seen = new Set();
    const seenLinks = new Set();
    const typeLabel = labelOverride || TYPE_LABEL_BY_ID[typeId] || "Files";

    const addLink = (rawUrl, el, kind) => {
      const url = absoluteUrl(rawUrl);
      if (!url || isIgnoredLinkHost(url) || seenLinks.has(url)) return;
      seenLinks.add(url);
      const title = elementTitle(el, cls);
      links.push({
        title,
        url,
        kind: kind || (isMediaUrl(url) ? "Video/audio" : "External link"),
        className: cls.name,
        classNo: cls.classNo,
      });
    };

    const add = (rawUrl, el) => {
      const url = absoluteUrl(rawUrl);
      if (!url || !isFileUrl(url) || seen.has(url)) return;
      seen.add(url);
      const title = elementTitle(el, cls);
      if (isMediaUrl(url)) {
        media.push({ title, url });
        addLink(url, el, "Video/audio");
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

    doc.querySelectorAll("[onclick], a[href], iframe[src], video[src], audio[src], source[src]").forEach((el) => {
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

      const extCall = onclick.match(/openExternalContent\s*\(\s*['"]([^'"]+)['"]/);
      if (extCall) {
        addLink(extCall[1], el, "External link");
        return;
      }

      const frame = onclick.match(/loadIframe\s*\(\s*['"]([^'"]+)['"]/);
      if (frame) {
        const targetUrl = frame[1].split("#")[0];
        if (isFileUrl(absoluteUrl(targetUrl))) add(targetUrl, el);
        else addLink(targetUrl, el);
        return;
      }

      if (href) {
        const cleanHref = href.split("#")[0];
        const absHref = absoluteUrl(cleanHref);
        if (absHref && isFileUrl(absHref)) {
          add(cleanHref, el);
        } else if (
          absHref &&
          !/^(#|javascript:)/i.test(href.trim()) &&
          el.closest(".tab-content, .content-type-area, .coursecontentnotes, .link-preview")
        ) {
          addLink(cleanHref, el);
        }
      }
      if (src) {
        const cleanSrc = src.split("#")[0];
        const absSrc = absoluteUrl(cleanSrc);
        if (absSrc && isFileUrl(absSrc)) {
          add(cleanSrc, el);
        } else if (
          absSrc &&
          (el.matches("video, audio, source") ||
            el.closest(".tab-content, .content-type-area, .coursecontentnotes"))
        ) {
          addLink(cleanSrc, el);
        }
      }
    });

    const mcqQuestions = parseMcqQuestions(doc);
    if (mcqQuestions.length) {
      const unitScope = cleanId(cls.unitId || (unit && unit.id) || cls.id);
      const fp = mcqFingerprint(mcqQuestions);
      const unitTitle = cleanText((unit && unit.name) || cls.name || "Unit");
      items.push({
        url: `pesu-mcq://${unitScope}/${fp}`,
        title: `${unitTitle} MCQs`,
        syntheticMcqs: mcqQuestions,
        unitName: unitTitle,
        classId: cls.id,
        className: cls.name,
        classNo: cls.classNo,
        subjectId: cls.subjectId,
        unitId: unitScope,
        typeId,
        typeLabel,
      });
    }

    return { items, media, links };
  }

  /* ───────────── scan ───────────── */

  async function scanSelection(ctx, units, labels, callbacks, shouldCancel) {
    const hooks = callbacks || {};
    const typeMap = pageTypeMap();
    const labelById = Object.assign({}, TYPE_LABEL_BY_ID);
    const typeIds = [];
    labels.forEach((label) => {
      const id = typeMap[label] || DEFAULT_TYPE_IDS[label];
      if (id && id !== "1" && id !== "10") {
        labelById[id] = label;
        if (typeIds.indexOf(id) === -1) typeIds.push(id);
      }
    });

    const prepared = new Array(units.length);
    const failures = [];

    // Discover class lists across all selected units in parallel.
    await Promise.all(
      units.map(async (unit, i) => {
        if (shouldCancel && shouldCancel()) throw cancelledError();
        if (hooks.onUnit) hooks.onUnit({ unit, index: i, count: units.length });
        try {
          const classes = await classesForUnit(ctx, unit);
          prepared[i] = { unit, classes, groups: [], failures: [] };
          if (!classes.length) {
            prepared[i].failures.push({
              label: unit.name,
              reason: "No classes found in this unit",
            });
          }
        } catch (err) {
          failures.push({ label: unit.name, reason: err.message || String(err) });
          prepared[i] = { unit, classes: [], groups: [], failures: [] };
        }
      })
    );

    const tasks = [];
    const taskResultsByUnit = prepared.map(() => []);
    prepared.forEach((entry, unitIdx) => {
      entry.classes.forEach((cls) => {
        typeIds.forEach((typeId) => {
          const slot = taskResultsByUnit[unitIdx].length;
          taskResultsByUnit[unitIdx].push(null);
          tasks.push({ unitIdx, slot, entry, cls, typeId });
        });
      });
    });

    const totalRequests = tasks.length;
    const SCAN_CONCURRENCY = 8;
    let done = 0;
    let found = 0;
    let cursor = 0;

    const scanWorker = async () => {
      while (cursor < tasks.length) {
        if (shouldCancel && shouldCancel()) throw cancelledError();
        const task = tasks[cursor++];
        const { unitIdx, slot, entry, cls, typeId } = task;
        const typeLabel = labelById[typeId] || TYPE_LABEL_BY_ID[typeId] || typeId;

        try {
          const text = await fetchHtml({
            controllerMode: "6403",
            actionType: "60",
            selectedData: cls.subjectId || ctx.subjectId || ctx.courseId,
            id: typeId,
            unitid: cls.id,
          });
          const parsed = parseLinks(text, cls, typeId, typeLabel, entry.unit);
          found += parsed.items.length;
          taskResultsByUnit[unitIdx][slot] = { parsed, cls, typeId, typeLabel };
        } catch (err) {
          if ((err.message || "").indexOf("session has expired") >= 0) throw err;
          taskResultsByUnit[unitIdx][slot] = { error: err, cls, typeId, typeLabel };
        }

        done++;
        if (hooks.onRequest) {
          hooks.onRequest({
            unit: entry.unit,
            className: cls.name,
            typeLabel,
            done,
            total: totalRequests,
            found,
          });
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(SCAN_CONCURRENCY, tasks.length || 1) }, scanWorker)
    );

    prepared.forEach((entry, unitIdx) => {
      const seenUrls = new Set();
      const seenLinkKeys = new Set();
      const byType = new Map();
      const linksByType = new Map();
      typeIds.forEach((id) => {
        byType.set(id, []);
        linksByType.set(id, []);
      });

      // Apply parsed items/links in exact class order so output & dedup stay deterministic.
      for (const res of taskResultsByUnit[unitIdx]) {
        if (!res) continue;
        if (res.error) {
          entry.failures.push({
            label: `${res.cls.name} · ${res.typeLabel}`,
            reason: res.error.message || String(res.error),
          });
          continue;
        }
        res.parsed.items.forEach((item) => {
          if (seenUrls.has(item.url)) return;
          seenUrls.add(item.url);
          byType.get(res.typeId).push(item);
        });
        (res.parsed.links || []).forEach((lnk) => {
          const linkKey = `${res.typeId}:${lnk.url}`;
          if (seenLinkKeys.has(linkKey)) return;
          seenLinkKeys.add(linkKey);
          linksByType.get(res.typeId).push(lnk);
        });
      }

      const unitTitle = cleanText((entry.unit && entry.unit.name) || "Unit");
      typeIds.forEach((id) => {
        const unitLinks = linksByType.get(id) || [];
        if (unitLinks.length) {
          const typeLabel = labelById[id] || TYPE_LABEL_BY_ID[id] || id;
          byType.get(id).push({
            url: `pesu-links://${cleanId(entry.unit.id || unitTitle)}/${id}`,
            title: "Links",
            syntheticLinks: unitLinks,
            unitName: unitTitle,
            classId: "",
            className: unitTitle,
            classNo: "",
            subjectId: ctx.subjectId || ctx.courseId || "",
            unitId: cleanId(entry.unit.id),
            typeId: id,
            typeLabel,
          });
        }
      });

      entry.groups = typeIds.map((id) => ({
        typeId: id,
        typeLabel: labelById[id] || TYPE_LABEL_BY_ID[id] || id,
        items: byType.get(id) || [],
      }));
    });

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

  async function ensureScriptGroup(readyFn, action, label) {
    if (readyFn()) return;
    const response = await sendMessage({ action });
    if (!response.ok) {
      throw new Error(response.error || `Could not load ${label}`);
    }
    for (let i = 0; i < 40 && !readyFn(); i++) {
      await sleep(50);
    }
    if (!readyFn()) {
      throw new Error(`${label} did not finish loading. Reload the page and retry.`);
    }
  }

  async function ensureLibs() {
    await ensureScriptGroup(() => Boolean(window.PDFLib && window.JSZip), "ENSURE_PACK_LIBS", "the PDF/ZIP helpers");
  }

  async function ensurePdfJs() {
    await ensureScriptGroup(() => Boolean(window.pdfjsLib), "ENSURE_PDFJS_LIB", "the PDF decryption helper");
  }

  // Standard PDF password padding bytes (ISO 32000-1 Section 7.6.3.3).
  const PDF_PWD_PADDING = new Uint8Array([
    0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
    0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
    0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
    0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
  ]);

  const MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

  function md5Bytes(input) {
    const src = input instanceof Uint8Array ? input : new Uint8Array(input);
    const bitLen = src.length * 8;
    const padLen = ((56 - ((src.length + 1) % 64)) + 64) % 64;
    const msg = new Uint8Array(src.length + 1 + padLen + 8);
    msg.set(src, 0);
    msg[src.length] = 0x80;
    const dv = new DataView(msg.buffer);
    dv.setUint32(msg.length - 8, bitLen >>> 0, true);
    dv.setUint32(msg.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;

    for (let offset = 0; offset < msg.length; offset += 64) {
      let a = a0;
      let b = b0;
      let c = c0;
      let d = d0;
      for (let i = 0; i < 64; i++) {
        let f;
        let g;
        if (i < 16) {
          f = (b & c) | (~b & d);
          g = i;
        } else if (i < 32) {
          f = (d & b) | (~d & c);
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          f = b ^ c ^ d;
          g = (3 * i + 5) % 16;
        } else {
          f = c ^ (b | ~d);
          g = (7 * i) % 16;
        }
        const word = dv.getUint32(offset + g * 4, true);
        const temp = (a + f + MD5_K[i] + word) >>> 0;
        const rotated = ((temp << MD5_S[i]) | (temp >>> (32 - MD5_S[i]))) >>> 0;
        a = d;
        d = c;
        c = b;
        b = (b + rotated) >>> 0;
      }
      a0 = (a0 + a) >>> 0;
      b0 = (b0 + b) >>> 0;
      c0 = (c0 + c) >>> 0;
      d0 = (d0 + d) >>> 0;
    }

    const out = new Uint8Array(16);
    const outDv = new DataView(out.buffer);
    outDv.setUint32(0, a0, true);
    outDv.setUint32(4, b0, true);
    outDv.setUint32(8, c0, true);
    outDv.setUint32(12, d0, true);
    return out;
  }

  function rc4Crypt(key, data) {
    const s = new Uint8Array(256);
    for (let i = 0; i < 256; i++) s[i] = i;
    let j = 0;
    for (let i = 0; i < 256; i++) {
      j = (j + s[i] + key[i % key.length]) & 0xff;
      const tmp = s[i];
      s[i] = s[j];
      s[j] = tmp;
    }
    const out = new Uint8Array(data.length);
    let a = 0;
    let b = 0;
    for (let i = 0; i < data.length; i++) {
      a = (a + 1) & 0xff;
      b = (b + s[a]) & 0xff;
      const tmp = s[a];
      s[a] = s[b];
      s[b] = tmp;
      out[i] = data[i] ^ s[(s[a] + s[b]) & 0xff];
    }
    return out;
  }

  function bytesToHex(bytes) {
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  }

  function bytesEqual(a, b, len) {
    if (!a || !b || a.length < len || b.length < len) return false;
    for (let i = 0; i < len; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function objectKeyFor(fileKey, objNum, genNum, isAes) {
    const extra = isAes ? 9 : 5;
    const seed = new Uint8Array(fileKey.length + extra);
    seed.set(fileKey, 0);
    let p = fileKey.length;
    seed[p++] = objNum & 0xff;
    seed[p++] = (objNum >> 8) & 0xff;
    seed[p++] = (objNum >> 16) & 0xff;
    seed[p++] = genNum & 0xff;
    seed[p++] = (genNum >> 8) & 0xff;
    if (isAes) {
      seed[p++] = 0x73; // 's'
      seed[p++] = 0x41; // 'A'
      seed[p++] = 0x6c; // 'l'
      seed[p++] = 0x54; // 'T'
    }
    const digest = md5Bytes(seed);
    return digest.slice(0, Math.min(16, fileKey.length + 5));
  }

  function subtleCrypto() {
    return typeof globalThis !== "undefined" && globalThis.crypto && globalThis.crypto.subtle
      ? globalThis.crypto.subtle
      : null;
  }

  /* ─── AES-256 (PDF 2.0: V=5, R=5/6) ─────────────────────────────────────
     Streams and strings are PKCS7-padded, so WebCrypto decrypts them directly
     in decryptObjectBytes. /UE is the one exception: the32-byte file key
     wrapped in CBC with no padding, which WebCrypto refuses to decrypt - hence
     the small raw block decrypt below, used only for that single unwrap. */

  let aesSboxCache = null;
  let aesInvSboxCache = null;

  function aesSbox() {
    if (aesSboxCache) return aesSboxCache;
    // Standard AES S-box: multiplicative inverse in GF(2^8) then the affine
    // transform. Generated rather than transcribed so a table typo cannot get
    // past the NIST AES-256 vector in the acceptance test.
    const sbox = new Uint8Array(256);
    const rotl8 = (v, n) => (((v << n) | (v >> (8 - n))) & 0xff);
    let p = 1;
    let q = 1;
    do {
      p = (p ^ ((p << 1) & 0xff) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
      q = (q ^ (q << 1)) & 0xff;
      q = (q ^ (q << 2)) & 0xff;
      q = (q ^ (q << 4)) & 0xff;
      if (q & 0x80) q ^= 0x09;
      const x = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4);
      sbox[p] = (x ^ 0x63) & 0xff;
    } while (p !== 1);
    sbox[0] = 0x63;

    const inv = new Uint8Array(256);
    for (let i = 0; i < 256; i++) inv[sbox[i]] = i;
    aesSboxCache = sbox;
    aesInvSboxCache = inv;
    return sbox;
  }

  function aesInvSbox() {
    aesSbox();
    return aesInvSboxCache;
  }

  function aes256ExpandKey(key) {
    const sbox = aesSbox();
    const w = new Uint32Array(60);
    for (let i = 0; i < 8; i++) {
      w[i] =
        ((key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3]) >>> 0;
    }
    let rcon = 1;
    const subWord = (t) =>
      ((sbox[(t >>> 24) & 0xff] << 24) |
        (sbox[(t >>> 16) & 0xff] << 16) |
        (sbox[(t >>> 8) & 0xff] << 8) |
        sbox[t & 0xff]) >>>
      0;
    for (let i = 8; i < 60; i++) {
      let t = w[i - 1];
      if (i % 8 === 0) {
        t = subWord(((t << 8) | (t >>> 24)) >>> 0);
        t = (t ^ (rcon << 24)) >>> 0;
        rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 0xff;
      } else if (i % 8 === 4) {
        t = subWord(t);
      }
      w[i] = (w[i - 8] ^ t) >>> 0;
    }
    return w;
  }

  function aes256DecryptBlock(w, block) {
    const inv = aesInvSbox();
    const s = new Uint8Array(16);
    s.set(block);
    const addRoundKey = (wordIdx) => {
      for (let c = 0; c < 4; c++) {
        const kw = w[wordIdx + c];
        s[4 * c] ^= (kw >>> 24) & 0xff;
        s[4 * c + 1] ^= (kw >>> 16) & 0xff;
        s[4 * c + 2] ^= (kw >>> 8) & 0xff;
        s[4 * c + 3] ^= kw & 0xff;
      }
    };
    const invShiftRows = () => {
      const t = s.slice();
      for (let r = 1; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          s[r + 4 * c] = t[r + 4 * ((c - r + 4) % 4)];
        }
      }
    };
    const gfMul = (a, b) => {
      let r = 0;
      let x = a;
      let n = b;
      while (n) {
        if (n & 1) r ^= x;
        x = ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;
        n >>= 1;
      }
      return r;
    };

    addRoundKey(56);
    for (let round = 13; round >= 1; round--) {
      invShiftRows();
      for (let i = 0; i < 16; i++) s[i] = inv[s[i]];
      addRoundKey(round * 4);
      for (let c = 0; c < 4; c++) {
        const i = 4 * c;
        const a = s[i];
        const b = s[i + 1];
        const d = s[i + 2];
        const e = s[i + 3];
        s[i] = gfMul(a, 14) ^ gfMul(b, 11) ^ gfMul(d, 13) ^ gfMul(e, 9);
        s[i + 1] = gfMul(a, 9) ^ gfMul(b, 14) ^ gfMul(d, 11) ^ gfMul(e, 13);
        s[i + 2] = gfMul(a, 13) ^ gfMul(b, 9) ^ gfMul(d, 14) ^ gfMul(e, 11);
        s[i + 3] = gfMul(a, 11) ^ gfMul(b, 13) ^ gfMul(d, 9) ^ gfMul(e, 14);
      }
    }
    invShiftRows();
    for (let i = 0; i < 16; i++) s[i] = inv[s[i]];
    addRoundKey(0);
    return s;
  }

  function aes256CbcDecryptRaw(key, iv, data) {
    const w = aes256ExpandKey(key);
    const out = new Uint8Array(data.length);
    let prev = iv;
    for (let off = 0; off < data.length; off += 16) {
      const block = data.subarray(off, off + 16);
      const plain = aes256DecryptBlock(w, block);
      for (let j = 0; j < 16; j++) out[off + j] = plain[j] ^ prev[j];
      prev = block;
    }
    return out;
  }

  async function aes128CbcEncryptRaw(key, iv, data) {
    const subtle = subtleCrypto();
    if (!subtle) throw new Error("WebCrypto unavailable for AES encryption");
    const cryptoKey = await subtle.importKey("raw", key, { name: "AES-CBC" }, false, ["encrypt"]);
    const ct = await subtle.encrypt({ name: "AES-CBC", iv }, cryptoKey, data);
    // WebCrypto appends a PKCS7 block; Algorithm 2.B needs raw CBC, and this
    // input is always a whole number of blocks, so that block is dropped.
    return new Uint8Array(ct).slice(0, data.length);
  }

  // PDF 2.0 Algorithm 2.B with the empty password: check /U, then unwrap the
  //32-byte file encryption key from /UE. Returns null on any mismatch so the
  // caller falls back to the raster path - exactly what happened before.
  async function deriveAes256FileKey(U, UE, revision) {
    const subtle = subtleCrypto();
    if (!subtle || (revision !== 5 && revision !== 6)) return null;
    if (!U || U.length < 48 || !UE || UE.length !== 32) return null;

    const password = new Uint8Array(0);
    const userPassword = U.subarray(0, 32);
    const validationSalt = U.subarray(32, 40);
    const keySalt = U.subarray(40, 48);
    const cat = (a, b) => {
      const out = new Uint8Array(a.length + b.length);
      out.set(a, 0);
      out.set(b, a.length);
      return out;
    };

    // _hash(password, input, userBytes): R=5 is one SHA-256; R=6 runs
    // Algorithm 2.B - repeat {AES-128-CBC encrypt (no padding) of (k x64),
    // then hash picked by sum(first 16 bytes of e) mod 3} until64 rounds have
    // passed and e's last byte stops growing past i - 32.
    const hash = async (input, userBytes) => {
      if (revision === 5) {
        return new Uint8Array(await subtle.digest("SHA-256", input));
      }
      let k = new Uint8Array(await subtle.digest("SHA-256", input)).subarray(0, 32);
      let e = new Uint8Array([0]);
      let i = 0;
      while (i < 64 || e[e.length - 1] > i - 32) {
        const combined = new Uint8Array(password.length + k.length + userBytes.length);
        combined.set(password, 0);
        combined.set(k, password.length);
        combined.set(userBytes, password.length + k.length);
        const k1 = new Uint8Array(combined.length * 64);
        for (let j = 0; j < 64; j++) k1.set(combined, j * combined.length);
        e = await aes128CbcEncryptRaw(k.subarray(0, 16), k.subarray(16, 32), k1);
        let sum = 0;
        for (let b = 0; b < 16; b++) sum += e[b];
        const r = sum % 3;
        k = new Uint8Array(
          await subtle.digest(r === 0 ? "SHA-256" : r === 1 ? "SHA-384" : "SHA-512", e)
        );
        i++;
      }
      return k.subarray(0, 32);
    };

    const empty = new Uint8Array(0);
    const uCheck = await hash(cat(password, validationSalt), empty);
    if (!bytesEqual(uCheck, userPassword, 32)) return null;
    const uKey = await hash(cat(password, keySalt), empty);
    return aes256CbcDecryptRaw(uKey, new Uint8Array(16), UE);
  }

  async function decryptObjectBytes(fileKey, objNum, genNum, mode, rawBytes) {
    if (mode === "identity") return rawBytes;
    const data = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    if (!data.length) return data;

    if (mode === "v2") {
      return rc4Crypt(objectKeyFor(fileKey, objNum, genNum, false), data);
    }

    if (mode === "aes256") {
      // AESV3: every object is encrypted with the file key itself - no
      // per-object derivation (ISO 32000-2). PKCS7 padding means WebCrypto
      // can do the whole job.
      if (data.length <= 16) return new Uint8Array(0);
      const subtle = subtleCrypto();
      if (!subtle) throw new Error("WebCrypto unavailable for AES decryption");
      const iv = data.slice(0, 16);
      const ct = data.slice(16);
      const cryptoKey = await subtle.importKey("raw", fileKey, { name: "AES-CBC" }, false, ["decrypt"]);
      const plain = await subtle.decrypt({ name: "AES-CBC", iv }, cryptoKey, ct);
      return new Uint8Array(plain);
    }

    if (mode === "aes128") {
      if (data.length <= 16) return new Uint8Array(0);
      const subtle = subtleCrypto();
      if (!subtle) throw new Error("WebCrypto unavailable for AES decryption");
      const iv = data.slice(0, 16);
      const ct = data.slice(16);
      const objKey = objectKeyFor(fileKey, objNum, genNum, true);
      const cryptoKey = await subtle.importKey("raw", objKey, { name: "AES-CBC" }, false, ["decrypt"]);
      const plain = await subtle.decrypt({ name: "AES-CBC", iv }, cryptoKey, ct);
      return new Uint8Array(plain);
    }

    throw new Error(`Unsupported PDF crypt mode: ${mode}`);
  }

  // Decrypt standard owner-locked PDFs (RC4-40/128 or AES-128 with empty user
  // password) natively inside pdf-lib so pages stay crisp vector graphics and
  // merge in milliseconds without rasterizing every slide to JPEG.
  async function decryptLockedPdfAndCopy(bytes, target, shouldCancel) {
    const PDFLib = window.PDFLib;
    const {
      PDFDocument,
      PDFName,
      PDFDict,
      PDFArray,
      PDFString,
      PDFHexString,
      PDFRawStream,
      PDFNumber,
      PDFBool,
      PDFRef,
    } = PDFLib;

    let encDoc;
    try {
      encDoc = await PDFDocument.load(bytes, {
        ignoreEncryption: true,
        updateMetadata: false,
      });
    } catch {
      return null;
    }

    try {
      if (!encDoc || !encDoc.getPageCount || encDoc.getPageCount() === 0) return null;

      const ctx = encDoc.context;
      const encEntry = ctx.trailerInfo && ctx.trailerInfo.Encrypt;
      if (!encEntry) return null;

      const encryptDict = ctx.lookupMaybe(encEntry, PDFDict);
      if (!encryptDict) return null;

      const filter = encryptDict.lookupMaybe(PDFName.of("Filter"), PDFName);
      if (filter && filter !== PDFName.of("Standard")) return null;

      const vNum = encryptDict.lookupMaybe(PDFName.of("V"), PDFNumber);
      const rNum = encryptDict.lookupMaybe(PDFName.of("R"), PDFNumber);
      const oObj = encryptDict.lookup(PDFName.of("O"));
      const uObj = encryptDict.lookup(PDFName.of("U"));
      const pNum = encryptDict.lookupMaybe(PDFName.of("P"), PDFNumber);
      if (!vNum || !rNum || !oObj || !uObj || !pNum) return null;

      const V = vNum.asNumber();
      const R = rNum.asNumber();
      if (V === 5) {
        // PDF 2.0 AES-256 owner-locks: accepted here, key unwrapped from /UE
        // below. Anything but R=5/6 stays unsupported (falls back to raster).
        if (R !== 5 && R !== 6) return null;
      } else if ((V !== 1 && V !== 2 && V !== 4) || (R !== 2 && R !== 3 && R !== 4)) {
        return null;
      }

      const O = typeof oObj.asBytes === "function" ? oObj.asBytes() : null;
      const U = typeof uObj.asBytes === "function" ? uObj.asBytes() : null;
      if (!O || !U || O.length < 32 || U.length < 32) return null;

      const idArr = ctx.trailerInfo.ID ? ctx.lookupMaybe(ctx.trailerInfo.ID, PDFArray) : null;
      const id0Obj = idArr && idArr.size() > 0 ? idArr.get(0) : null;
      const id0 = id0Obj && typeof id0Obj.asBytes === "function" ? id0Obj.asBytes() : new Uint8Array(0);

      const emObj = encryptDict.lookupMaybe(PDFName.of("EncryptMetadata"), PDFBool);
      const encryptMetadata = emObj ? emObj.asBoolean() : true;

      let stmMode = "v2";
      let strMode = "v2";
      let keyLenBits = 128;

      if (V === 1) {
        keyLenBits = 40;
      } else if (V === 2) {
        const lenObj = encryptDict.lookupMaybe(PDFName.of("Length"), PDFNumber);
        keyLenBits = lenObj ? lenObj.asNumber() : 128;
      } else if (V === 4) {
        const cfDict = encryptDict.lookupMaybe(PDFName.of("CF"), PDFDict);
        const resolveCf = (keyName) => {
          const cfName = encryptDict.lookupMaybe(PDFName.of(keyName), PDFName);
          if (!cfName || cfName === PDFName.of("Identity")) return { mode: "identity", bits: 128 };
          if (!cfDict) return null;
          const entryDict = cfDict.lookupMaybe(cfName, PDFDict);
          if (!entryDict) return null;
          const cfm = entryDict.lookupMaybe(PDFName.of("CFM"), PDFName);
          const lObj = entryDict.lookupMaybe(PDFName.of("Length"), PDFNumber);
          const lVal = lObj ? lObj.asNumber() : 16;
          const bits = lVal <= 32 ? lVal * 8 : lVal;
          if (cfm === PDFName.of("AESV2")) return { mode: "aes128", bits };
          if (cfm === PDFName.of("V2")) return { mode: "v2", bits };
          if (cfm === PDFName.of("None")) return { mode: "identity", bits };
          return null;
        };
        const stmInfo = resolveCf("StmF");
        const strInfo = resolveCf("StrF");
        if (!stmInfo || !strInfo) return null;
        stmMode = stmInfo.mode;
        strMode = strInfo.mode;
        const lenObj = encryptDict.lookupMaybe(PDFName.of("Length"), PDFNumber);
        keyLenBits = lenObj ? lenObj.asNumber() : Math.max(stmInfo.bits, strInfo.bits, 128);
      }

      if (V === 5) {
        // V=5 always uses AES-256 with the file key directly, whatever the
        // crypt filter's CFM says (ISO 32000-2; pdf.js treats it the same).
        stmMode = "aes256";
        strMode = "aes256";
      }

      const keyLenBytes = Math.max(5, Math.min(16, Math.floor(keyLenBits / 8)));
      const needsSubtle =
        stmMode === "aes128" || stmMode === "aes256" || strMode === "aes128" || strMode === "aes256";
      if (needsSubtle && !subtleCrypto()) return null;

      let fileKey;
      if (V === 5) {
        // PDF 2.0 Algorithm 2.B with the empty password: /U validates, /UE
        // unwraps the32-byte file key (AES-256-CBC, zero IV, no padding).
        const ueObj = encryptDict.lookup(PDFName.of("UE"));
        const UE = ueObj && typeof ueObj.asBytes === "function" ? ueObj.asBytes() : null;
        fileKey = await deriveAes256FileKey(U, UE, R);
        if (!fileKey) return null;
      } else {
        // Algorithm 2: compute encryption key for empty user password "".
        const pVal = pNum.asNumber() | 0;
        const tailLen = R >= 4 && !encryptMetadata ? 4 : 0;
        const kInput = new Uint8Array(32 + 32 + 4 + id0.length + tailLen);
        kInput.set(PDF_PWD_PADDING, 0);
        kInput.set(O.subarray(0, 32), 32);
        kInput[64] = pVal & 0xff;
        kInput[65] = (pVal >> 8) & 0xff;
        kInput[66] = (pVal >> 16) & 0xff;
        kInput[67] = (pVal >>> 24) & 0xff;
        kInput.set(id0, 68);
        if (tailLen) {
          const t = 68 + id0.length;
          kInput[t] = 0xff;
          kInput[t + 1] = 0xff;
          kInput[t + 2] = 0xff;
          kInput[t + 3] = 0xff;
        }

        let digest = md5Bytes(kInput);
        if (R >= 3) {
          for (let i = 0; i < 50; i++) {
            digest = md5Bytes(digest.subarray(0, keyLenBytes));
          }
        }
        fileKey = digest.slice(0, keyLenBytes);

        // Verify empty user password against /U before modifying any objects.
        if (R === 2) {
          const expected = rc4Crypt(fileKey, PDF_PWD_PADDING);
          if (!bytesEqual(expected, U, 32)) return null;
        } else {
          const uSeed = new Uint8Array(PDF_PWD_PADDING.length + id0.length);
          uSeed.set(PDF_PWD_PADDING, 0);
          uSeed.set(id0, PDF_PWD_PADDING.length);
          let uCheck = rc4Crypt(fileKey, md5Bytes(uSeed));
          for (let i = 1; i <= 19; i++) {
            const iterKey = new Uint8Array(fileKey.length);
            for (let j = 0; j < fileKey.length; j++) iterKey[j] = fileKey[j] ^ i;
            uCheck = rc4Crypt(iterKey, uCheck);
          }
          if (!bytesEqual(uCheck, U, 16)) return null;
        }
      }

      const encRefObjNum = encEntry instanceof PDFRef ? encEntry.objectNumber : -1;

      const streamHasIdentityCrypt = (dict) => {
        if (!dict) return false;
        const f = dict.lookup(PDFName.of("Filter"));
        if (f === PDFName.of("Crypt")) {
          const dp = dict.lookupMaybe(PDFName.of("DecodeParms"), PDFDict);
          const name = dp && dp.lookupMaybe(PDFName.of("Name"), PDFName);
          return !name || name === PDFName.of("Identity");
        }
        if (f instanceof PDFArray) {
          const arr = f.asArray();
          const dpArr = dict.lookupMaybe(PDFName.of("DecodeParms"), PDFArray);
          for (let idx = 0; idx < arr.length; idx++) {
            if (arr[idx] === PDFName.of("Crypt")) {
              const dp = dpArr ? dpArr.lookupMaybe(idx, PDFDict) : null;
              const name = dp && dp.lookupMaybe(PDFName.of("Name"), PDFName);
              if (!name || name === PDFName.of("Identity")) return true;
            }
          }
        }
        return false;
      };

      const decryptStringsInContainer = async (container, objNum, genNum) => {
        if (strMode === "identity") return;
        if (container instanceof PDFDict) {
          for (const [k, v] of container.entries()) {
            if (v instanceof PDFString || v instanceof PDFHexString) {
              const plain = await decryptObjectBytes(fileKey, objNum, genNum, strMode, v.asBytes());
              container.set(k, PDFHexString.of(bytesToHex(plain)));
            } else if (v instanceof PDFDict || v instanceof PDFArray) {
              await decryptStringsInContainer(v, objNum, genNum);
            }
          }
        } else if (container instanceof PDFArray) {
          for (let i = 0; i < container.size(); i++) {
            const v = container.get(i);
            if (v instanceof PDFString || v instanceof PDFHexString) {
              const plain = await decryptObjectBytes(fileKey, objNum, genNum, strMode, v.asBytes());
              container.set(i, PDFHexString.of(bytesToHex(plain)));
            } else if (v instanceof PDFDict || v instanceof PDFArray) {
              await decryptStringsInContainer(v, objNum, genNum);
            }
          }
        }
      };

      const indirectList = ctx.enumerateIndirectObjects();
      const jobs = [];
      for (const [ref, obj] of indirectList) {
        if (ref === encEntry || ref.objectNumber === encRefObjNum) continue;
        jobs.push(
          (async () => {
            if (shouldCancel && shouldCancel()) throw cancelledError();
            if (obj instanceof PDFRawStream) {
              const sType = obj.dict.lookupMaybe(PDFName.of("Type"), PDFName);
              if (sType === PDFName.of("XRef")) return;
              await decryptStringsInContainer(obj.dict, ref.objectNumber, ref.generationNumber);
              if (!encryptMetadata && sType === PDFName.of("Metadata")) return;
              if (stmMode !== "identity" && !streamHasIdentityCrypt(obj.dict)) {
                const plainStream = await decryptObjectBytes(
                  fileKey,
                  ref.objectNumber,
                  ref.generationNumber,
                  stmMode,
                  obj.contents
                );
                obj.contents = plainStream;
                obj.dict.set(PDFName.of("Length"), PDFNumber.of(plainStream.length));
              }
            } else if (obj instanceof PDFString || obj instanceof PDFHexString) {
              if (strMode !== "identity") {
                const plain = await decryptObjectBytes(
                  fileKey,
                  ref.objectNumber,
                  ref.generationNumber,
                  strMode,
                  obj.asBytes()
                );
                ctx.assign(ref, PDFHexString.of(bytesToHex(plain)));
              }
            } else if (obj instanceof PDFDict || obj instanceof PDFArray) {
              await decryptStringsInContainer(obj, ref.objectNumber, ref.generationNumber);
            }
          })()
        );
      }

      await Promise.all(jobs);
      delete ctx.trailerInfo.Encrypt;

      const pages = await target.copyPages(encDoc, encDoc.getPageIndices());
      pages.forEach((page) => target.addPage(page));
      return pages.length;
    } catch (err) {
      if (isFatal(err)) throw err;
      return null;
    }
  }

  async function mergeEncryptedPdfViaPdfJs(bytes, target, shouldCancel) {
    await ensurePdfJs();
    const copy = new Uint8Array(bytes.slice(0));
    const loadingTask = window.pdfjsLib.getDocument({ data: copy, disableWorker: true });
    const pdfDoc = await loadingTask.promise;
    const canvases = [document.createElement("canvas"), document.createElement("canvas")];
    const ctxs = canvases.map((c) => c.getContext("2d", { alpha: false }));
    let count = 0;

    try {
      let pendingEmbed = null;
      for (let p = 1; p <= pdfDoc.numPages; p++) {
        if (shouldCancel && shouldCancel()) throw cancelledError();
        const slot = (p - 1) & 1;
        const canvas = canvases[slot];
        const ctx = ctxs[slot];

        const page = await pdfDoc.getPage(p);
        const baseVp = page.getViewport({ scale: 1 });
        // Dynamic raster quality: aim for ~168 dpi instead of a fixed pixel
        // width, so A4s, 4:3 slides, 16:9 slides and scans each get pixel
        // counts fitting their own physical size. Clamped to [1, 3.5]x, then
        // capped at 6 MP so a single canvas stays around 24 MB of RGBA.
        let scale = 168 / 72;
        if (scale < 1) scale = 1;
        else if (scale > 3.5) scale = 3.5;
        const budget = 6000000;
        if (baseVp.width * baseVp.height * scale * scale > budget) {
          scale = Math.sqrt(budget / Math.max(baseVp.width * baseVp.height, 1));
        }
        const renderVp = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.round(renderVp.width));
        canvas.height = Math.max(1, Math.round(renderVp.height));
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
        page.cleanup();

        const prevPromise = pendingEmbed;
        pendingEmbed = (async () => {
          const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
          if (!blob) throw new Error("Could not encode decrypted page");
          const jpgBuf = await blob.arrayBuffer();
          const img = await target.embedJpg(jpgBuf);
          if (prevPromise) await prevPromise;
          const outPage = target.addPage([baseVp.width, baseVp.height]);
          outPage.drawImage(img, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });
        })();
        count++;
        if (p % 6 === 0) await sleep(0);
      }
      if (pendingEmbed) await pendingEmbed;
      return count;
    } finally {
      canvases.forEach((c) => {
        c.width = 0;
        c.height = 0;
      });
      try {
        await pdfDoc.destroy();
      } catch {
        /* ignore cleanup errors */
      }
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

    if (/^text\/csv/i.test(mime)) return { ext: hintedExt || ".csv", isPdf: false };
    if (/^text\/plain/i.test(mime)) return { ext: hintedExt || ".txt", isPdf: false };
    if (/^application\/json/i.test(mime)) return { ext: hintedExt || ".json", isPdf: false };
    if (/^image\//i.test(mime)) return { ext: hintedExt || ".img", isPdf: false };
    if (hintedExt) return { ext: hintedExt, isPdf: false };

    // PESU serves extensionless CSV/txt datasets as application/octet-stream without filenames
    if (bytesView.length > 0) {
      const sampleLen = Math.min(4096, bytesView.length);
      let printable = 0;
      let hasNul = false;
      for (let i = 0; i < sampleLen; i++) {
        const b = bytesView[i];
        if (b === 0) {
          hasNul = true;
          break;
        }
        if ((b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13 || b >= 128) printable++;
      }
      if (!hasNul && printable / sampleLen >= 0.95) {
        const lines = header.slice(0, sampleLen).split(/\r?\n/).filter((l) => l.trim());
        if (lines.length >= 2) {
          const c0 = (lines[0].match(/,/g) || []).length;
          const c1 = (lines[1].match(/,/g) || []).length;
          if (c0 >= 1 && c0 === c1) return { ext: ".csv", isPdf: false };
        }
        return { ext: ".txt", isPdf: false };
      }
    }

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

  function toWinAnsi(raw) {
    return String(raw == null ? "" : raw)
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, "-")
      .replace(/\u2192/g, "->")
      .replace(/\u2264/g, "<=")
      .replace(/\u2265/g, ">=")
      .replace(/\u2260/g, "!=")
      .replace(/\u00D7/g, "x")
      .replace(/\u00F7/g, "/")
      .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function wrapPdfText(text, font, fontSize, maxWidth) {
    const clean = toWinAnsi(text);
    if (!clean) return [""];
    const words = clean.split(" ");
    const lines = [];
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
          current = word;
        } else {
          let chunk = "";
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        }
      }
    }
    if (current) lines.push(current);
    return lines.length ? lines : [""];
  }

  async function renderMcqPdfBytes(item) {
    await ensureLibs();
    const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
    const pdf = await PDFDocument.create();
    const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);

    const pageW = 595.28;
    const pageH = 841.89;
    const margin = 44;
    const maxW = pageW - margin * 2;
    const black = rgb ? rgb(0.08, 0.09, 0.11) : undefined;
    const muted = rgb ? rgb(0.38, 0.41, 0.45) : undefined;
    const green = rgb ? rgb(0.06, 0.45, 0.22) : undefined;

    let page = pdf.addPage([pageW, pageH]);
    let y = pageH - margin;

    const ensureSpace = (needed) => {
      if (y - needed < margin) {
        page = pdf.addPage([pageW, pageH]);
        y = pageH - margin;
      }
    };

    const title = toWinAnsi(`${item.unitName || item.className || "Course"} - MCQs (${item.syntheticMcqs.length} Questions)`);
    for (const line of wrapPdfText(title, fontBold, 14, maxW)) {
      ensureSpace(20);
      page.drawText(line, { x: margin, y, size: 14, font: fontBold, color: black });
      y -= 20;
    }
    y -= 6;

    const letters = "abcdefghijklmnopqrstuvwxyz";
    item.syntheticMcqs.forEach((q, qi) => {
      const qNum = `${qi + 1}.`;
      const qLines = wrapPdfText(`${qNum} ${q.question}`, fontBold, 10.5, maxW);
      const estHeight = qLines.length * 14 + (q.options || []).length * 14 + 10;
      if (estHeight < pageH - margin * 2) {
        ensureSpace(Math.min(estHeight, 90));
      }
      for (const line of qLines) {
        ensureSpace(15);
        page.drawText(line, { x: margin, y, size: 10.5, font: fontBold, color: black });
        y -= 14;
      }
      y -= 2;

      (q.options || []).forEach((opt, oi) => {
        const prefix = `(${letters[oi] || String(oi + 1)})`;
        const suffix = opt.correct ? "  [Correct]" : "";
        const optFont = opt.correct ? fontBold : fontRegular;
        const optColor = opt.correct ? green : muted;
        const optLines = wrapPdfText(`${prefix} ${opt.text}${suffix}`, optFont, 10, maxW - 14);
        for (const line of optLines) {
          ensureSpace(14);
          page.drawText(line, { x: margin + 14, y, size: 10, font: optFont, color: optColor });
          y -= 13.5;
        }
      });

      y -= 8;
    });

    const out = await pdf.save();
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  }

  function formatLinksTextBytes(item) {
    const unitTitle = cleanText(item.unitName || item.className || "Course");
    const typeLabel = cleanText(item.typeLabel || "Links");
    const links = item.syntheticLinks || [];
    const lines = [
      `${unitTitle} - ${typeLabel} (${links.length} link${links.length === 1 ? "" : "s"})`,
      "============================================================",
      "",
    ];
    links.forEach((lnk, idx) => {
      lines.push(`${idx + 1}. ${cleanText(lnk.title || "Link")}`);
      if (lnk.kind) lines.push(`   Type: ${cleanText(lnk.kind)}`);
      if (lnk.className) lines.push(`   Class: ${cleanText(lnk.className)}`);
      lines.push(`   URL: ${String(lnk.url || "").trim()}`);
      lines.push("");
    });
    const encoded = new TextEncoder().encode(lines.join("\n"));
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
  }

  async function fetchFileBytes(item) {
    if (item && Array.isArray(item.syntheticMcqs)) {
      const bytes = await renderMcqPdfBytes(item);
      return {
        bytes,
        contentType: "application/pdf",
        disposition: "",
      };
    }

    if (item && Array.isArray(item.syntheticLinks)) {
      const bytes = formatLinksTextBytes(item);
      return {
        bytes,
        contentType: "text/plain; charset=utf-8",
        disposition: 'attachment; filename="Links.txt"',
      };
    }

    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await directFetchBytes(item.url);
      } catch (err) {
        lastError = err;
        // A TypeError usually indicates CORS/network block; skip pointless retry and fall back cleanly.
        if (err && err.name === "TypeError") break;
        if (attempt === 0) await sleep(120);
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
    let base = sanitizeName(title, "file", 80);
    const titleExt = extensionOf(base);
    if (titleExt && titleExt.toLowerCase() === String(ext).toLowerCase()) {
      base = base.slice(0, -titleExt.length).replace(/[.\s]+$/g, "");
    }
    const prefix = number == null ? "" : `${String(number).padStart(2, "0")}_`;
    return `${prefix}${base || "file"}${ext}`;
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
    const PREFETCH_AHEAD = 8;
    const itemIndexMap = new Map();
    allItems.forEach((entry, idx) => itemIndexMap.set(entry.item, idx));
    const prefetchMap = new Map();

    const startPrefetchWindow = (fromIndex) => {
      if (shouldCancel && shouldCancel()) return;
      let queued = 0;
      for (let k = fromIndex + 1; k < allItems.length && queued < PREFETCH_AHEAD; k++) {
        const nextItem = allItems[k].item;
        if (nextItem.syntheticMcqs || nextItem.syntheticLinks) continue;
        if (!prefetchMap.has(nextItem)) {
          const p = fetchFileBytes(nextItem).catch((err) => ({ __prefetchErr: err }));
          prefetchMap.set(nextItem, p);
        }
        queued++;
      }
    };

    const getFileBytesPipelined = async (item) => {
      const idx = itemIndexMap.get(item);
      if (typeof idx === "number") startPrefetchWindow(idx);
      const pending = prefetchMap.get(item);
      if (!pending) return fetchFileBytes(item);
      prefetchMap.delete(item);
      const result = await pending;
      if (result && result.__prefetchErr) throw result.__prefetchErr;
      return result;
    };

    if (allItems.length) startPrefetchWindow(-1);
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

    const originalsAdd = (unit, index, group, title, bytes, ext, opts) => {
      const name = uniquePath(
        `Originals/${unitFolderName(unit, index)}/${sanitizeName(group.typeLabel, "Files", 24)}/${sanitizeName(title, "file", 80)}${ext}`,
        usedPaths
      );
      zip.file(name, bytes);
      originals.push(name);
      originalMeta.push({
        path: name,
        unit,
        index,
        group,
        title,
        ext,
        keepInOriginals: Boolean(opts && opts.keepInOriginals),
      });
      zipEntries.push(name);
    };

    const saveMediaLinkAsText = (unit, index, group, item) => {
      const bytes = formatLinksTextBytes({
        unitName: unit.name,
        typeLabel: group.typeLabel,
        syntheticLinks: [{ title: item.title, url: item.url, kind: "Video/audio", className: item.className }],
      });
      originalsAdd(unit, index, group, `${item.title}_link`, bytes, ".txt", { keepInOriginals: true });
    };

    // When a merge selection contained no usable PDFs, rebuild the already
    // downloaded originals as the normal as-is folder layout instead of
    // fetching every file a second time.
    const rebuildAsIs = async () => {
      const rebuilt = new JSZip();
      const rebuiltUsed = new Set();
      for (const meta of originalMeta) {
        const bytes = await zip.file(meta.path).async("uint8array");
        const targetPath = meta.keepInOriginals
          ? uniquePath(meta.path, rebuiltUsed)
          : (() => {
              return uniquePath(
                makeZipPath(
                  meta.unit,
                  meta.index,
                  meta.group.typeLabel,
                  fileNameFor(null, meta.title, meta.ext)
                ),
                rebuiltUsed
              );
            })();
        rebuilt.file(targetPath, bytes);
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
          for (const item of group.items) {
            if (shouldCancel && shouldCancel()) throw cancelledError();
            try {
              const file = await getFileBytesPipelined(item);
              track(file.bytes);
              const detected = detectFile(file.bytes, file.disposition, item.title, file.contentType);
              if (item.syntheticLinks) {
                originalsAdd(entry.unit, i, group, item.title, file.bytes, ".txt", { keepInOriginals: true });
              } else if (detected.isMedia) {
                saveMediaLinkAsText(entry.unit, i, group, item);
              } else {
                const path = uniquePath(
                  makeZipPath(entry.unit, i, group.typeLabel, fileNameFor(null, item.title, detected.ext)),
                  usedPaths
                );
                zip.file(path, file.bytes);
                zipEntries.push(path);
                if (detected.isPdf) pdfCount++;
              }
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
              const file = await getFileBytesPipelined(item);
              track(file.bytes);
              const detected = detectFile(file.bytes, file.disposition, item.title, file.contentType);

              if (!detected.isPdf) {
                if (detected.isMedia) {
                  saveMediaLinkAsText(entry.unit, i, group, item);
                } else {
                  originalsAdd(entry.unit, i, group, item.title, file.bytes, detected.ext, {
                    keepInOriginals: Boolean(item.syntheticLinks),
                  });
                }
                fetchDone++;
                if (cb.onFile) {
                  cb.onFile({ done: fetchDone, total, item, unit: entry.unit, bytesSoFar: fetchedBytes });
                }
                continue;
              }

              const target = singleDoc || docs.get(`${i}:${group.typeId}`);
              try {
                // Avoid ignoreEncryption in PDFDocument.load - pdf-lib copies
                // ciphertext streams undecrypted, turning merged locked slides white.
                const source = await PDFDocument.load(file.bytes, {
                  updateMetadata: false,
                });
                const pages = await target.copyPages(source, source.getPageIndices());
                pages.forEach((page) => target.addPage(page));
                pdfCount++;
                pdfPages += pages.length;
              } catch (mergeError) {
                if (/encrypt/i.test(String(mergeError && mergeError.message))) {
                  try {
                    const vectorPages = await decryptLockedPdfAndCopy(file.bytes, target, shouldCancel);
                    if (vectorPages && vectorPages > 0) {
                      pdfCount++;
                      pdfPages += vectorPages;
                    } else {
                      const decryptedPages = await mergeEncryptedPdfViaPdfJs(file.bytes, target, shouldCancel);
                      pdfCount++;
                      pdfPages += decryptedPages;
                    }
                  } catch (decryptErr) {
                    if (isFatal(decryptErr)) throw decryptErr;
                    originalsAdd(entry.unit, i, group, item.title, file.bytes, ".pdf");
                    failures.push({
                      label: `${item.className} · ${item.title}`,
                      reason: "Could not decrypt/merge this PDF; kept the original",
                    });
                  }
                } else {
                  originalsAdd(entry.unit, i, group, item.title, file.bytes, ".pdf");
                  failures.push({
                    label: `${item.className} · ${item.title}`,
                    reason: "Could not merge this PDF; kept the original",
                  });
                }
              }
            } catch (err) {
              if (isFatal(err)) throw err;
              failures.push({ label: `${item.className} · ${item.title}`, reason: err.message || String(err) });
            }
            fetchDone++;
            if (cb.onFile) {
              cb.onFile({ done: fetchDone, total, item, unit: entry.unit, bytesSoFar: fetchedBytes });
            }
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
      parseMcqQuestions,
      parseDomClassLinks,
      pageTypeMap,
      detectFile,
      sanitizeName,
      fileNameFor,
      unitFolderName,
      courseParts,
      dispositionFilename,
      absoluteUrl,
      md5Bytes,
      rc4Crypt,
      decryptLockedPdfAndCopy,
    },
  };
})();
