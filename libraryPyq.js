// PESU-MAX-style question-paper (PYQ) fetching for PESU Academy's library.
// Adapted to plain ES modules for this MV3 extension (no cheerio/jszip).

const LIBRARY_BASE_URL = "http://14.143.33.149";
const LOGIN_URL = `${LIBRARY_BASE_URL}/MyPage.aspx`;
const SEARCH_URL = `${LIBRARY_BASE_URL}/Search.aspx`;
const LIBRARY_AUTH_COOKIE = ".ASPXFORMSAUTH";

const LIBRARY_MEMBER_ID = "UEVTMTIwMjEwMDkzMw==";
const LIBRARY_PASSWORD = "UEVTSk5NellyVzk=";

const PYQ_CATEGORY = "Digital Library";
const STORAGE_KEY = "pesuLibrarySearchCacheV2";
const LINKS_KEY = "pesuLibraryPaperLinksV1";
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

async function fetchFormTokens(storageKey, url) {
  const res = await fetch(url, { method: "GET", credentials: "include", headers: { Referer: `${LIBRARY_BASE_URL}/` } });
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
  const res = await fetch(LOGIN_URL, {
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
  const m = code.match(/^[A-Z]{2}\d{2}(?=[A-Z])/);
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

function librarySearchTitle(query) {
  const ck = courseKeyFromQuery(query);
  return ck ? `${ck})` : String(query || "");
}

async function getSearchTokens(refresh) {
  // fetch search page
  const res = await fetch(SEARCH_URL, {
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
  const res = await fetch(SEARCH_URL, {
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
  const fresh = page.results.filter((i) => !seenIds.has(i.id));
  const results = [...entry.results, ...fresh];
  const complete = !page.nextCursor || fresh.length === 0;
  return {
    ...entry,
    totalResults: Math.max(page.totalResults || 0, results.length),
    results,
    rawIds: [...(entry.rawIds || []), ...fresh.map((i) => i.id)],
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

  const pageLimit = maxPages > 0 ? maxPages : (needsAllPages ? 10 : 4);
  for (let pc = 1; pc < pageLimit && !entry.complete; pc++) {
    const page = readSearchPage(await fetchNextSearchPage({ query, year, cursor: entry.nextCursor }), query);
    entry = appendSearchPage(entry, page);
  }

  const results = sortResultsByRecency(entry.results);
  return {
    ...entry,
    results,
    totalResults: courseKeyFromQuery(query) ? results.length : entry.totalResults,
  };
}

function recordNumberFromId(recordId) {
  return (String(recordId || "").match(/DL\s*(\d+)/i) || [])[1] || "";
}

function attachPaperLinks(results) {
  return results.map((r) => {
    const downloadPath = r.downloadPath || "";
    return {
      ...r,
      downloadPath,
      downloadUrl: toLibraryUrl(downloadPath),
      canDownload: Boolean(downloadPath || recordNumberFromId(r.recordId)),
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
  if (!entry) {
    entry = await performLibrarySearch({ query: cleanQuery, year: cleanYear });
    // Never cache an empty search — a transient library failure would otherwise
    // make the course look like it has no papers for the rest of the day.
    if (entry.results.length > 0) await writeCachedSearch(cacheKey, entry);
  }
  return { ...entry, results: await attachPaperLinks(entry.results) };
}

export async function openLibraryPyq(paper) {
  const url = paper.downloadUrl || toLibraryUrl(paper.downloadPath);
  if (!url) throw new Error("This paper is not available");
  await chrome.tabs.create({ url });
  return { url };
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
  const safeName = (paper.title || fallbackName).replace(/[<>:"/\\|?*]/g, "_").replace(/\s+/g, "_").slice(0, 120) || fallbackName;
  const fileName = safeName.toLowerCase().endsWith(".pdf") ? safeName : `${safeName}.pdf`;
  const downloadId = await new Promise((resolve, reject) => {
    chrome.downloads.download({ url: dataUrl, filename: `PESU_QPs/${fileName}`, saveAs: false }, (id) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(id);
    });
  });
  return { downloadId, fileName, sourceUrl: url };
}
