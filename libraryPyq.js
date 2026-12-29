// PESU-MAX-style question-paper (PYQ) fetching for PESU Academy's library.
// Adapted to plain ES modules for this MV3 extension (no cheerio/jszip).

const LIBRARY_BASE_URL = "http://14.143.33.149";
const LOGIN_URL = `${LIBRARY_BASE_URL}/MyPage.aspx`;
const SEARCH_URL = `${LIBRARY_BASE_URL}/Search.aspx`;
const LIBRARY_AUTH_COOKIE = ".ASPXFORMSAUTH";

const LIBRARY_MEMBER_ID = "UEVTMTIwMjEwMDkzMw==";
const LIBRARY_PASSWORD = "UEVTSk5NellyVzk=";

const PYQ_CATEGORY = "Digital Library";
// V3: entries written before the download-link fields existed (or while the
// library answered without fnDownload markup) pinned rows with no href —
// "Open" went dead and Save reported "No PDF link for this record." A new key
// drops every one of them in one move.
const STORAGE_KEY = "pesuLibrarySearchCacheV3";
const TTL = 24 * 60 * 60 * 1000;

function decodeBase64(value) {
  try { return atob(value).trim(); } catch { return ""; }
}

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function decodeHtmlEntities(value) {
  return String(value || "")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .trim();
}

async function storageGet(key) {
  return new Promise((resolve) => {
    try { chrome.storage.local.get([key], (r) => resolve((r && r[key]) || null)); }
    catch { resolve(null); }
  });
}
async function storageSet(key, value) {
  return new Promise((resolve) => {
    try { chrome.storage.local.set({ [key]: value }, () => resolve()); }
    catch { resolve(); }
  });
}

function extractHiddenField(html, fieldName) {
  if (!html) return "";
  const patterns = [
    new RegExp(`name=["']${fieldName}["'][^>]*value=["']([^"']*)["']`, "i"),
    new RegExp(`id=["']${fieldName}["'][^>]*value=["']([^"']*)["']`, "i"),
    new RegExp(`value=["']([^"']*)["'][^>]*name=["']${fieldName}["']`, "i"),
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m && m[1]) return decodeHtmlEntities(m[1]);
  }
  return "";
}
function extractAspNetFields(html) {
  return {
    viewState: extractHiddenField(html, "__VIEWSTATE"),
    eventValidation: extractHiddenField(html, "__EVENTVALIDATION"),
    viewStateGenerator: extractHiddenField(html, "__VIEWSTATEGENERATOR"),
  };
}
function hasFormTokens(t) {
  return Boolean(t && t.viewState && t.eventValidation);
}

async function getLibraryAuthCookie() {
  return new Promise((resolve) => {
    try {
      chrome.cookies.get({ url: `${LIBRARY_BASE_URL}/`, name: LIBRARY_AUTH_COOKIE }, (c) => resolve(c || null));
    } catch { resolve(null); }
  });
}

const FETCH_TIMEOUT_MS = 10000;

async function hasLibraryHostPermission() {
  if (!chrome?.permissions?.contains) return true;
  return new Promise((resolve) => {
    try {
      chrome.permissions.contains({ origins: [`${LIBRARY_BASE_URL}/*`] }, (ok) => resolve(Boolean(ok)));
    } catch {
      resolve(true);
    }
  });
}

async function diagnoseFetchFailure(originalErr) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return new Error("You appear to be offline.");
  }
  const hasPerm = await hasLibraryHostPermission();
  if (!hasPerm) {
    return new Error(
      `Site access for ${LIBRARY_BASE_URL} is disabled. Enable it in edge://extensions -> PESU-BUDDY -> Site access.`
    );
  }
  // Probe with no-cors to tell a CORS/header block apart from a browser HTTPS-only or network block.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    await fetch(`${LIBRARY_BASE_URL}/MyPage.aspx`, {
      method: "GET",
      mode: "no-cors",
      credentials: "omit",
      signal: controller.signal,
    });
    return new Error(
      `Browser blocked the library request (${originalErr?.message || "Failed to fetch"}). Check extension site access for ${LIBRARY_BASE_URL}.`
    );
  } catch {
    return new Error(
      `Cannot reach ${LIBRARY_BASE_URL}. Check if Edge Automatic HTTPS (HTTPS-Only mode), a VPN/proxy, or firewall is blocking plain HTTP to 14.143.33.149.`
    );
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  if (!(await hasLibraryHostPermission())) {
    throw new Error(
      `Site access for ${LIBRARY_BASE_URL} is disabled. Enable it in edge://extensions -> PESU-BUDDY -> Site access.`
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("Library request timed out");
    }
    if (err && /failed to fetch/i.test(String(err.message || ""))) {
      throw await diagnoseFetchFailure(err);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFormTokens(storageKey, url) {
  const res = await fetchWithTimeout(url, {
    method: "GET",
    credentials: "include",
    headers: { Referer: `${LIBRARY_BASE_URL}/` },
  });
  const html = await res.text();
  if (!res.ok) throw new Error(`Library unavailable (HTTP ${res.status})`);
  const tokens = extractAspNetFields(html);
  if (!hasFormTokens(tokens)) throw new Error("Unable to read library form tokens");
  return tokens;
}

async function submitLogin(tokens, memberId, password) {
  const body = new URLSearchParams({
    __VIEWSTATE: tokens.viewState,
    __VIEWSTATEGENERATOR: tokens.viewStateGenerator,
    __EVENTVALIDATION: tokens.eventValidation,
    txtMemberid: memberId,
    txtPassword: password,
    signin: "Sign In",
  });
  const res = await fetchWithTimeout(LOGIN_URL, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: LOGIN_URL, Origin: LIBRARY_BASE_URL },
    body: body.toString(),
    redirect: "manual",
  });
  const redirected = res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400);
  const cookie = await getLibraryAuthCookie();
  return redirected && Boolean(cookie && cookie.value);
}

let loginInFlight = null;
async function loginToLibrary() {
  const memberId = decodeBase64(LIBRARY_MEMBER_ID);
  const password = decodeBase64(LIBRARY_PASSWORD);
  if (!memberId || !password) throw new Error("Missing library credentials");

  // try cached tokens not stored; just fetch fresh
  const tokens = await fetchFormTokens("login", LOGIN_URL);
  if (await submitLogin(tokens, memberId, password)) return;

  const fresh = await fetchFormTokens("login2", LOGIN_URL);
  if (await submitLogin(fresh, memberId, password)) return;

  throw new Error("Library login failed");
}
function loginWithCoalescing() {
  if (!loginInFlight) {
    loginInFlight = loginToLibrary().finally(() => { loginInFlight = null; });
  }
  return loginInFlight;
}
async function ensureLibraryCookie() {
  const c = await getLibraryAuthCookie();
  if (!c || !c.value) await loginWithCoalescing();
}

function toLibraryUrl(paperPath) {
  return paperPath ? `${LIBRARY_BASE_URL}/${String(paperPath).replace(/^\/+/, "")}` : "";
}

function extractRows(html) {
  // pull <tr>...</tr> blocks
  const rows = [];
  const re = /<tr\b[\s\S]*?<\/tr>/gi;
  let m;
  while ((m = re.exec(html)) !== null) rows.push(m[0]);
  return rows;
}

function parseRow(trHtml, index) {
  // The library marks up its rows with HTML-escaped quotes (`fnDownload(&#39;…&#39;)`)
  // and `&nbsp;` after labels, so decode first and match on plain text.
  const row = decodeHtmlEntities(trHtml).replace(/&nbsp;/g, " ");

  // title: bold span
  let title = "";
  const boldMatch = row.match(/<span[^>]*font-weight:\s*bold[^>]*>([\s\S]*?)<\/span>/i);
  if (boldMatch) title = normalizeText(boldMatch[1].replace(/<[^>]+>/g, ""));
  if (!title) {
    // fallback: first span text
    const anySpan = row.match(/<span[^>]*>([\s\S]*?)<\/span>/i);
    if (anySpan) title = normalizeText(anySpan[1].replace(/<[^>]+>/g, ""));
  }
  if (!title) return null;

  const dlMatch = row.match(/fnDownload\(\s*['"]([^'"]+)['"]\s*\)/i);
  const downloadPath = dlMatch ? dlMatch[1].trim() : "";

  // year
  let year = null;
  const yearLabel = row.match(/Year,Ed:[\s\S]{0,80}?<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/i);
  if (yearLabel) {
    const ym = normalizeText(yearLabel[1].replace(/<[^>]+>/g, "")).match(/\b(?:19|20)\d{2}\b/);
    if (ym) year = Number(ym[0]);
  }

  // record id (e.g. "DL13841 (&nbsp;Digital Library&nbsp;)")
  let recordId = "";
  const idLabel = row.match(/ID:[\s\S]{0,80}?<\/span>\s*<span[^>]*>\s*(DL\s*\d+)/i);
  if (idLabel) recordId = normalizeText(idLabel[1]);

  const callMatch = row.match(/Call_No:[\s\S]{0,80}?<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/i);
  const callNo = callMatch ? normalizeText(callMatch[1].replace(/<[^>]+>/g, "")) : "";

  const statusMatch = row.match(/Status:[\s\S]{0,60}?>\s*([A-Za-z]+)/i);
  const status = statusMatch ? statusMatch[1] : "Unknown";

  const courseCodeMatch = title.match(/\(([A-Z0-9]+)\)\s*$/i);
  const courseCode = courseCodeMatch ? courseCodeMatch[1] : "";

  const stableId = recordId || downloadPath || `${title}-${year}-${callNo}-${index}`;

  return {
    id: stableId,
    title,
    courseCode,
    year,
    recordId,
    callNo,
    status,
    downloadPath,
  };
}

function parseSearchResults(payload, query) {
  const rows = extractRows(payload);
  const parsed = [];
  rows.forEach((tr, i) => {
    const r = parseRow(tr, i);
    if (r) parsed.push(r);
  });

  let totalResults = parsed.length;
  const labelMatch = payload.match(/Total Search Results:\s*<span[^>]*>\s*(\d+)/i)
    || payload.match(/Label2\|\s*(\d+)/i)
    || payload.match(/id=["']Label2["'][^>]*>\s*(\d+)/i);
  if (labelMatch) totalResults = parseInt(labelMatch[1], 10) || totalResults;

  const hasNextPage = /Page\$Next/i.test(payload);
  return { query, totalResults, results: parsed, hasNextPage };
}

function subjectKeyFromCourseCode(courseCode) {
  const code = String(courseCode || "").trim().toUpperCase();
  const m = code.match(/^(?:[A-Z]{1,3})?\d{2}(?=[A-Z])/);
  const subjectKey = m ? code.slice(m[0].length) : code;
  return subjectKey.length >= 4 ? subjectKey : code;
}

function courseKeyFromQuery(query) {
  const cleaned = String(query || "").trim().toUpperCase().replace(/\)+$/, "");
  if (!cleaned) return "";
  const sk = subjectKeyFromCourseCode(cleaned);
  return /^[A-Z]{2,4}\d{3}[A-Z0-9]{0,3}$/.test(sk) ? sk : "";
}

function filterCourseKeyResults(results, query) {
  const courseKey = courseKeyFromQuery(query);
  if (!courseKey) return results;
  return results.filter((r) => subjectKeyFromCourseCode(r.courseCode) === courseKey);
}

const TITLE_STOPWORDS = new Set([
  "and", "or", "of", "in", "to", "for", "with", "using", "via",
  "the", "an", "on", "by", "from", "into", "paper", "question",
  "papers", "esa", "isa", "laboratory", "lab", "course", "subject",
]);

const TITLE_FILLER_WORDS = new Set([
  "introduction", "fundamentals", "principles", "basics", "basic",
  "elements", "foundation", "foundations", "advanced", "modern", "applied",
]);

const TITLE_ABBREVS = {
  arch: ["architecture"],
  sw: ["software"],
  mgmt: ["management"],
  engg: ["engineering"],
  eng: ["engineering"],
  sys: ["system"],
  prog: ["program"],
  algo: ["algorithm"],
  dbms: ["database", "management", "system"],
  oops: ["object", "oriented", "program"],
  oop: ["object", "oriented", "program"],
};

function stemTitleToken(word) {
  let w = String(word || "").toLowerCase();
  if (w === "oops" || w === "oop") return "oop";
  if (w.length >= 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length >= 4 && w.endsWith("s") && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

function tokenizeTitleWords(text, { dropFiller = false } = {}) {
  const cleaned = String(text || "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([A-Z0-9\s-]{4,}\)/gi, " ")
    .replace(/s\s*\/\s*w/gi, " software ")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!cleaned) return [];

  const raw = cleaned.split(/\s+/).filter(Boolean);
  const expanded = [];
  for (const tok of raw) {
    if (TITLE_ABBREVS[tok]) {
      expanded.push(...TITLE_ABBREVS[tok]);
    } else {
      const stemmed = stemTitleToken(tok);
      // Avoid matching just a stray 1-letter token except known languages like "c" or "r".
      if (stemmed.length >= 2 || stemmed === "c" || stemmed === "r") {
        expanded.push(stemmed);
      }
    }
  }

  // Drop trailing/standalone Roman numerals when other words exist so "SQL I" matches "SQL".
  const withoutRoman = expanded.filter((t) => !/^(?:i|ii|iii|iv|v)$/.test(t));
  const pool = withoutRoman.length ? withoutRoman : expanded;
  const nonStop = pool.filter((t) => !TITLE_STOPWORDS.has(t));
  const base = nonStop.length ? nonStop : pool;
  if (!dropFiller) return Array.from(new Set(base));
  const core = base.filter((t) => !TITLE_FILLER_WORDS.has(t));
  return Array.from(new Set(core.length ? core : base));
}

export function matchesSubjectTitle(paperTitle, subjectName, { allowSubset = false } = {}) {
  const required = tokenizeTitleWords(subjectName, { dropFiller: true });
  if (!required.length) return true;
  const have = new Set(tokenizeTitleWords(paperTitle, { dropFiller: false }));
  if (!have.size) return false;
  let hits = 0;
  for (const tok of required) {
    if (have.has(tok)) hits++;
  }
  if (hits === required.length) return true;

  // Handle syllabus titles with a secondary clause ("Software Architecture and Design Patterns")
  // matching shorter library titles ("Software Architecture") when all main-clause tokens match.
  const mainClause = String(subjectName || "").split(/\s+(?:and|&)\s+|\s+[-:]\s+/i)[0];
  const mainTokens = tokenizeTitleWords(mainClause, { dropFiller: true });
  if (mainTokens.length >= 2 && mainTokens.length < required.length) {
    if (mainTokens.every((tok) => have.has(tok))) return true;
  }

  if (!allowSubset || required.length <= 2) {
    return false;
  }
  // When course code already matched, allow 3+ word syllabus titles to match shorter
  // library QP titles while still blocking unrelated subjects (0 hits).
  return hits >= Math.max(2, Math.ceil(required.length * 0.5));
}

function filterResultsBySubjectName(results, subjectName, { isCodeQuery = false } = {}) {
  const cleanSubject = normalizeText(subjectName);
  if (!cleanSubject) return results;
  return results.filter((r) => matchesSubjectTitle(r.title, cleanSubject, { allowSubset: isCodeQuery }));
}

function librarySearchTitle(query) {
  const ck = courseKeyFromQuery(query);
  if (ck) return `${ck})`;
  // Search.aspx matches txtTitle as a SQL substring, so strip trailing subtitles
  // after separators (-, :) and only drop "&/and ..." when the left clause has
  // at least 2 words (avoids collapsing "Design and Analysis of Algorithms" to "Design").
  const withoutParens = String(query || "").replace(/\([^)]*\)/g, " ");
  const beforeSubtitle = withoutParens.split(/\s+[-:]\s+/i)[0];
  const andSplit = beforeSubtitle.split(/\s+(?:and|&)\s+/i);
  const leftWords = andSplit[0].replace(/[^a-zA-Z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  const chosen = andSplit.length > 1 && leftWords.length >= 2 ? andSplit[0] : beforeSubtitle;
  const clean = chosen.replace(/[^a-zA-Z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  return clean || String(query || "").replace(/[^a-zA-Z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

async function getSearchTokens(refresh) {
  // fetch search page
  const res = await fetchWithTimeout(SEARCH_URL, {
    method: "GET",
    credentials: "include",
    headers: { Referer: `${LIBRARY_BASE_URL}/` },
  });
  const html = await res.text();
  if (!res.ok) throw new Error(`Library unavailable (HTTP ${res.status})`);
  const tokens = extractAspNetFields(html);
  if (!hasFormTokens(tokens)) throw new Error("Unable to read library form tokens");
  return tokens;
}

function buildSearchFields({ query, year }) {
  return {
    txtMemberid: "",
    txtPassword: "",
    txtTitle: librarySearchTitle(query),
    txtAuthor: "",
    txtYear: year || "",
    txtSubject: "",
    txtCallno: "",
    txtPublisher: "",
    cmbCategory: PYQ_CATEGORY,
    txtLocation: "",
    txtEdition: "",
    txtAccessNo: "",
  };
}

function buildSearchPayload({ query, year, viewState, eventValidation, viewStateGenerator }) {
  // A plain (non-AJAX) postback: the Sitefinity/UpdatePanel async postback the
  // library's UpdatePanel advertises answers with "0|error|500||" instead.
  const params = new URLSearchParams({
    __EVENTTARGET: "cmdSearch",
    __EVENTARGUMENT: "",
    __VIEWSTATE: viewState,
    __VIEWSTATEGENERATOR: viewStateGenerator,
    __VIEWSTATEENCRYPTED: "",
    __EVENTVALIDATION: eventValidation,
  });
  const fields = buildSearchFields({ query, year });
  for (const [k, v] of Object.entries(fields)) params.set(k, v);
  return params;
}

function buildPaginationPayload({ query, year, viewState, eventValidation, viewStateGenerator }) {
  const params = new URLSearchParams({
    __EVENTTARGET: "GridView1",
    __EVENTARGUMENT: "Page$Next",
    __VIEWSTATE: viewState,
    __VIEWSTATEGENERATOR: viewStateGenerator,
    __VIEWSTATEENCRYPTED: "",
    __EVENTVALIDATION: eventValidation,
  });
  const fields = buildSearchFields({ query, year });
  for (const [k, v] of Object.entries(fields)) params.set(k, v);
  return params;
}

async function postSearch(formData) {
  const res = await fetchWithTimeout(SEARCH_URL, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: SEARCH_URL,
      Origin: LIBRARY_BASE_URL,
    },
    body: formData.toString(),
  });
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new Error("Library login failed");
  if (!res.ok) throw new Error(`Library search failed (HTTP ${res.status})`);
  if (!/GridView1|Label2/i.test(text)) throw new Error("Unexpected library search response");
  return text;
}

async function fetchFirstSearchPage({ query, year }) {
  await ensureLibraryCookie();
  const tokens = await getSearchTokens();
  return postSearch(buildSearchPayload({ query, year, ...tokens }));
}

async function fetchNextSearchPage({ query, year, cursor }) {
  return postSearch(buildPaginationPayload({ query, year, ...cursor }));
}

function readSearchPage(responseText, query) {
  const parsed = parseSearchResults(responseText, query);
  const fields = extractAspNetFields(responseText);
  const cursor = parsed.hasNextPage && parsed.results.length > 0 && hasFormTokens(fields) ? fields : null;
  return {
    totalResults: parsed.totalResults,
    results: filterCourseKeyResults(parsed.results, query),
    rawIds: parsed.results.map((r) => r.id),
    nextCursor: cursor,
  };
}

function appendSearchPage(entry, page) {
  const seenIds = new Set(entry.results.map((i) => i.id));
  const seenRaw = new Set(entry.rawIds || []);
  const fresh = page.results.filter((i) => !seenIds.has(i.id));
  const freshRaw = (page.rawIds || []).filter((id) => !seenRaw.has(id));
  const results = [...entry.results, ...fresh];
  // Only stop pagination when there's no next cursor OR the raw page repeated with zero new IDs;
  // do NOT stop early solely because a filtered subset on page 1 was empty.
  const complete = !page.nextCursor || freshRaw.length === 0;
  return {
    ...entry,
    totalResults: Math.max(page.totalResults || 0, results.length),
    results,
    rawIds: [...(entry.rawIds || []), ...freshRaw],
    complete,
    nextCursor: complete ? null : page.nextCursor,
  };
}

function sortResultsByRecency(results) {
  return [...results].sort((a, b) => (b.year || 0) - (a.year || 0));
}

async function performLibrarySearch({ query, year }, { loadAllPages = false, maxPages = 0 } = {}) {
  const needsAllPages = loadAllPages || Boolean(courseKeyFromQuery(query));
  const firstPage = readSearchPage(await fetchFirstSearchPage({ query, year }), query);
  let entry = appendSearchPage({ query, year, totalResults: 0, results: [], complete: false, nextCursor: null, rawIds: [] }, firstPage);

  const pageLimit = maxPages > 0 ? maxPages : (needsAllPages ? 5 : 4);
  let pageFetchFailed = false;
  for (let pc = 1; pc < pageLimit && !entry.complete; pc++) {
    try {
      const page = readSearchPage(await fetchNextSearchPage({ query, year, cursor: entry.nextCursor }), query);
      entry = appendSearchPage(entry, page);
    } catch {
      // Return already-fetched pages instead of failing/hanging the entire search,
      // but remember the failure so a partial result is never cached as complete.
      pageFetchFailed = true;
      break;
    }
  }

  const results = sortResultsByRecency(entry.results);
  return {
    ...entry,
    results,
    totalResults: courseKeyFromQuery(query) ? results.length : entry.totalResults,
    pageFetchFailed,
  };
}

function attachPaperLinks(results) {
  return results.map((r) => {
    const downloadPath = r.downloadPath || "";
    return {
      ...r,
      downloadPath,
      downloadUrl: toLibraryUrl(downloadPath),
    };
  });
}

async function readCachedSearch(key) {
  const stored = await storageGet(STORAGE_KEY);
  const entry = stored && stored[key];
  if (entry && Date.now() - entry.savedAt < TTL) return entry.value;
  return null;
}
async function writeCachedSearch(key, value) {
  try {
    const stored = (await storageGet(STORAGE_KEY)) || {};
    const entries = Object.entries(stored).filter(([, e]) => e && Date.now() - e.savedAt < TTL);
    const filtered = entries.filter(([k]) => k !== key);
    filtered.unshift([key, { savedAt: Date.now(), value }]);
    const bounded = {};
    let size = 0;
    for (const [k, e] of filtered.slice(0, 30)) {
      size += JSON.stringify(e).length * 2;
      if (size > 2 * 1024 * 1024) break;
      bounded[k] = e;
    }
    await storageSet(STORAGE_KEY, bounded);
  } catch {}
}

function searchCacheKey(query, year, subjectName = "") {
  return JSON.stringify([String(query || "").toLowerCase(), String(year || ""), String(subjectName || "").toLowerCase()]);
}

export async function searchLibraryPyqs({ query, year, subjectName }) {
  const cleanQuery = normalizeText(query);
  const cleanYear = normalizeText(year);
  const cleanSubjectName = normalizeText(subjectName);
  if (!cleanQuery) throw new Error("Search query is required");

  const cacheKey = searchCacheKey(cleanQuery, cleanYear, cleanSubjectName);
  let entry = await readCachedSearch(cacheKey);
  // An entry saved while the library answered with rows that carried no
  // download link would pin "No PDF link for this record" for a whole day.
  // Treat it as a miss and ask the library again.
  if (entry && Array.isArray(entry.results) && entry.results.length > 0 &&
      entry.results.every((r) => !r || !r.downloadPath)) {
    entry = null;
  }
  if (!entry) {
    entry = await performLibrarySearch({ query: cleanQuery, year: cleanYear });
    // A session cookie the library server already invalidated still passes
    // ensureLibraryCookie's "is there a cookie?" check, and the search then
    // answers with the full result grid minus every fnDownload button: rows
    // render, but none carries a link — "Open" goes dead and Save reports
    // "No PDF link for this record". Sign in afresh and search once more.
    if (entry.results.length > 0 && entry.results.every((r) => !r.downloadPath)) {
      try {
        await loginToLibrary();
        const retried = await performLibrarySearch({ query: cleanQuery, year: cleanYear });
        if (retried.results.some((r) => r.downloadPath)) entry = retried;
      } catch {
        // Keep the first response; the read-time guard will treat the cached
        // link-less entry as a miss and try again on the next search.
      }
    }
    if (cleanSubjectName) {
      const isCodeQuery = Boolean(courseKeyFromQuery(cleanQuery));
      const filtered = filterResultsBySubjectName(entry.results, cleanSubjectName, { isCodeQuery });
      entry = {
        ...entry,
        results: filtered,
        totalResults: filtered.length,
      };
    }
    // Never cache an empty search — a transient library failure would otherwise
    // make the course look like it has no papers for the rest of the day.
    // A search that died mid-pagination returns its rows to the caller but is
    // not cached either: the next search must fetch the missing pages again.
    if (entry.results.length > 0 && !entry.pageFetchFailed) await writeCachedSearch(cacheKey, entry);
  }
  return { ...entry, results: await attachPaperLinks(entry.results) };
}

export async function downloadLibraryPyq(paper) {
  const url = paper.downloadUrl || toLibraryUrl(paper.downloadPath);
  if (!url) throw new Error("This paper is not available");
  const res = await fetch(url, { method: "GET", credentials: "omit" });
  if (!res.ok) throw new Error(`Unable to download file (HTTP ${res.status})`);
  const buffer = await res.arrayBuffer();
  if (!new TextDecoder().decode(buffer.slice(0, 5)).startsWith("%PDF-")) {
    throw new Error("Library returned an invalid PDF.");
  }
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const dataUrl = `data:application/pdf;base64,${btoa(binary)}`;
  const fallbackName = `PYQ_${Date.now()}`;
  const safeName = (paper.title || fallbackName).replace(/[<>:"/\\|?*]/g, "_").replace(/\s+/g, "_").slice(0, 80) || fallbackName;
  const fileName = safeName.toLowerCase().endsWith(".pdf") ? safeName : `${safeName}.pdf`;
  const downloadId = await new Promise((resolve, reject) => {
    chrome.downloads.download({ url: dataUrl, filename: `PESU_QPs/${fileName}`, saveAs: false }, (id) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(id);
    });
  });
  return { downloadId, fileName, sourceUrl: url };
}
