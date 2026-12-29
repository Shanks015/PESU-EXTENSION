chrome.runtime.onInstalled.addListener(() => {
  chrome.declarativeContent.onPageChanged.removeRules(undefined, () => {
    chrome.declarativeContent.onPageChanged.addRules([
      {
        conditions: [
          new chrome.declarativeContent.PageStateMatcher({
            pageUrl: { hostSuffix: "pesuacademy.com" }
          })
        ],
        actions: [new chrome.declarativeContent.ShowAction()]
      }
    ]);
  });
});

import { searchLibraryPyqs, downloadLibraryPyq } from './libraryPyq.js';

// When the extension is reloaded/updated, content scripts already injected in
// open tabs keep running the old code (and often behave like a stale build).
// Reloading those tabs makes sure the freshly registered scripts take over.
function reloadPesuTabs() {
  try {
    chrome.tabs.query({ url: ["https://*.pesuacademy.com/*", "https://pesuacademy.com/*"] }, (tabs) => {
      (tabs || []).forEach((tab) => {
        try {
          chrome.tabs.reload(tab.id);
        } catch {
          /* ignore */
        }
      });
    });
  } catch {
    /* ignore */
  }
}
chrome.runtime.onInstalled.addListener(reloadPesuTabs);
chrome.runtime.onStartup.addListener(reloadPesuTabs);

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "OPEN_TAB") {
    const openTab = (url, done) => {
      if (!url) {
        done(false, "No URL");
        return;
      }
      try {
        chrome.tabs.create({ url }, () => {
          const error = chrome.runtime.lastError;
          done(!error, error && error.message);
        });
      } catch (err) {
        done(false, err.message || String(err));
      }
    };

    openTab(request.url, (ok, error) => {
      // A blob URL can be refused in some Chrome builds. The signed page URL is
      // the next best option before giving up.
      if (ok || !request.fallbackUrl || request.fallbackUrl === request.url) {
        sendResponse({ ok, error });
        return;
      }
      openTab(request.fallbackUrl, (again, nextError) => {
        sendResponse({ ok: again, error: nextError });
      });
    });

    return true;
  }

  if (request.action === "FETCH_SIGNED_PDF") {
    (async () => {
      try {
        const response = await fetch(request.url, {
          credentials: "include",
          redirect: "follow"
        });

        const buffer = await response.arrayBuffer();
        const header = new TextDecoder().decode(buffer.slice(0, 5));

        if (header !== "%PDF-") {
          sendResponse({
            ok: false,
            error: `Expected PDF, got "${header}" (HTTP ${response.status})`
          });
          return;
        }

        sendResponse({ ok: true, data: Array.from(new Uint8Array(buffer)) });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || String(err) });
      }
    })();

    return true;
  }

  function injectTabScripts(sender, files, sendResponse) {
    const tabId = sender.tab && sender.tab.id;
    if (typeof tabId !== "number") {
      sendResponse({ ok: false, error: "No tab to inject into" });
      return false;
    }
    const target = { tabId };
    if (typeof sender.frameId === "number") target.frameIds = [sender.frameId];
    try {
      chrome.scripting.executeScript({ target, files }, () => {
        const error = chrome.runtime.lastError;
        sendResponse({ ok: !error, error: error && error.message });
      });
    } catch (err) {
      sendResponse({ ok: false, error: err.message || String(err) });
    }
    return true;
  }

  // The course downloader uses pdf-lib and JSZip only when the user actually
  // downloads, so the 600 KB of libraries is not paid on every page load.
  if (request.action === "ENSURE_PACK_LIBS") {
    return injectTabScripts(sender, ["lib/pdf-lib.min.js", "lib/jszip.min.js"], sendResponse);
  }

  // Lazy-load pdf.js in-thread when merging owner-locked/encrypted PESU PDFs.
  if (request.action === "ENSURE_PDFJS_LIB") {
    return injectTabScripts(sender, ["pdf.worker.min.js", "pdf.min.js"], sendResponse);
  }

  // Fallback for when a content-script fetch of a redirected signed file is
  // still refused by CORS: the worker is not subject to the page's CORS rules.
  if (request.action === "FETCH_COURSE_FILE") {
    const MAX_BYTES = 12 * 1024 * 1024;
    (async () => {
      try {
        if (!request.url) throw new Error("No file URL");
        const response = await fetch(request.url, {
          credentials: "include",
          redirect: "follow",
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const declared = Number(response.headers.get("Content-Length") || 0);
        if (declared && declared > MAX_BYTES) {
          sendResponse({ ok: false, error: "FILE_TOO_LARGE", size: declared });
          return;
        }

        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > MAX_BYTES) {
          sendResponse({ ok: false, error: "FILE_TOO_LARGE", size: buffer.byteLength });
          return;
        }

        sendResponse({
          ok: true,
          data: Array.from(new Uint8Array(buffer)),
          contentType: response.headers.get("Content-Type") || "",
          contentDisposition: response.headers.get("Content-Disposition") || "",
        });
      } catch (err) {
        sendResponse({ ok: false, error: err.message || String(err) });
      }
    })();
    return true;
  }

  if (request.action === "searchLibraryPyqs") {
    searchLibraryPyqs({ query: request.query, year: request.year, subjectName: request.subjectName })
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "downloadLibraryPyq") {
    downloadLibraryPyq(request.paper || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_PING") {
    sendResponse({ ok: true });
    return false;
  }

  if (request.action === "PESU_ATT_GET_STATE") {
    handlePesuAttGetState(request)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_AUTO_LOGIN") {
    handlePesuAttAutoLogin()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_LOGIN_PASSWORD") {
    handlePesuAttLoginPassword(request)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_LOGIN_AND_PREFETCH") {
    handlePesuAttLoginAndPrefetch(request)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_OTP_SEND") {
    handlePesuAttOtpSend(request)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_OTP_VERIFY") {
    handlePesuAttOtpVerify(request)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_LOGOUT") {
    handlePesuAttLogout()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_FETCH_LIST") {
    handlePesuAttFetchList(request)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_FETCH_SUBJECT_REPORT") {
    handlePesuAttFetchSubjectReport(request)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "PESU_ATT_FETCH_ALL_REPORTS") {
    handlePesuAttFetchAllReports(request)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

});

/* ───────────── PESU Mobile Day-to-Day Attendance API ───────────── */

const PESU_API_ORIGIN = "https://www.pesuacademy.com";
const PESU_ATT_AUTH_KEY = "pesuMobileAuth";
const PESU_ATT_CACHE_KEY = "pesuDailyAttCache";
const PESU_ATT_CRED_VAULT_KEY = "pesuMobileCredVault";
const PESU_ATT_CRED_KEY_NAME = "pesuMobileCredKey";
// Last automatic sign-in result, so the page can tell "network down" apart
// from "the saved password was rejected (it may have changed)".
const PESU_ATT_LOGIN_ISSUE_KEY = "pesuMobileLoginIssue";
const PESU_ATT_CACHE_TTL_MS = 3 * 60 * 1000;
const PESU_ATT_MAX_CACHED_SEMESTERS = 6;
const PESU_ATT_CRITICAL_KEYS = new Set([
  PESU_ATT_AUTH_KEY,
  PESU_ATT_CRED_VAULT_KEY,
  PESU_ATT_CRED_KEY_NAME,
]);

function attStorageGet(key) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get({ [key]: null }, (res) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(res ? res[key] : null);
      });
    } catch {
      resolve(null);
    }
  });
}

function attStorageSetRaw(key, value) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.set({ [key]: value }, () => {
        const err = chrome.runtime.lastError;
        resolve(err ? { ok: false, error: err.message || "Storage write failed." } : { ok: true });
      });
    } catch (err) {
      resolve({ ok: false, error: err?.message || String(err) });
    }
  });
}

async function attStorageSet(key, value) {
  const first = await attStorageSetRaw(key, value);
  if (first.ok || !PESU_ATT_CRITICAL_KEYS.has(key)) return first;
  // If local storage quota is full from caches, drop expendable caches and retry
  // so login session and encrypted credential vault never silently fail to persist.
  await attStorageRemove([PESU_ATT_CACHE_KEY, "pesuLibrarySearchCacheV3", "pesuAssignmentCacheV1"]);
  return attStorageSetRaw(key, value);
}

function attStorageRemove(keys) {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.remove(keys, () => resolve());
    } catch {
      resolve();
    }
  });
}

function decodeJwtExpMs(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return 0;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4);
    const payload = JSON.parse(atob(b64));
    return payload && typeof payload.exp === "number" ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function sanitizeMobileUser(raw) {
  if (!raw || typeof raw !== "object") return {};
  return {
    userId: raw.userId || "",
    loginId: raw.loginId || "",
    name: raw.name || "",
    className: raw.className || "",
    sectionName: raw.sectionName || "",
    program: raw.program || "",
    branch: raw.branch || "",
    programId: raw.programId ?? "",
    classId: raw.classId ?? "",
    batchClass: raw.batchClass != null ? String(raw.batchClass) : "",
    classBatchSection: raw.classBatchSection != null ? String(raw.classBatchSection) : "",
    usertype: raw.usertype != null ? String(raw.usertype) : "2",
    userRoleId: raw.userRoleId != null ? String(raw.userRoleId) : "3",
    instId: raw.instId ?? 1,
    serverMode: raw.serverMode ?? 0,
    phone: raw.phone || "",
    email: raw.email || "",
  };
}

async function pesuPostForm(path, fields, { token = "", includeCookies = false } = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields || {})) {
    if (v !== undefined && v !== null) fd.append(k, String(v));
  }
  const headers = { Accept: "application/json, text/plain, */*" };
  if (token) headers.Authorization = `Bearer ${token}`;
  // A stalled request would leave the attendance panel spinning forever, so
  // every PESU call gets a hard deadline.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  let res;
  try {
    res = await fetch(PESU_API_ORIGIN + path, {
      method: "POST",
      headers,
      credentials: includeCookies ? "include" : "omit",
      body: fd,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, text, json };
}

async function resolveAttendanceMenuIds(token, user) {
  const fallback = { attMenuId: "11106", coursesMenuId: "11100" };
  try {
    const res = await pesuPostForm(
      "/MAcademy/mobile/dispatcher",
      {
        action: 27,
        mode: 13,
        appId: 7,
        userTypeId: user?.usertype || "2",
        roleId: user?.userRoleId || "3",
      },
      { token }
    );
    if (!Array.isArray(res.json)) return fallback;
    const att =
      res.json.find((m) => /^attendance$/i.test(String(m.MenuName || "").trim()) && m.MenuType === 2) ||
      res.json.find((m) => /attendance/i.test(String(m.MenuName || "")));
    const courses =
      res.json.find((m) => /^my courses$/i.test(String(m.MenuName || "").trim()) && m.MenuType === 2) ||
      res.json.find((m) => /my courses/i.test(String(m.MenuName || "")));
    return {
      attMenuId: att?.FeatureMasterId ? String(att.FeatureMasterId) : fallback.attMenuId,
      coursesMenuId: courses?.FeatureMasterId ? String(courses.FeatureMasterId) : fallback.coursesMenuId,
    };
  } catch {
    return fallback;
  }
}

async function persistMobileSession(loginJson) {
  const user = sanitizeMobileUser(loginJson.mobileJsonObject);
  const accessToken = loginJson.accessToken;
  const menus = await resolveAttendanceMenuIds(accessToken, user);
  const expMs =
    decodeJwtExpMs(accessToken) ||
    Date.now() + Number(loginJson.accessTokenExpiryMinutes || 30) * 60 * 1000;
  const auth = {
    accessToken,
    refreshToken: loginJson.refreshToken || "",
    accessTokenExpiresAt: expMs,
    user,
    attMenuId: menus.attMenuId,
    coursesMenuId: menus.coursesMenuId,
    updatedAt: Date.now(),
  };
  await attStorageSet(PESU_ATT_AUTH_KEY, auth);
  return auth;
}

async function getOrCreateVaultCryptoKey() {
  if (!globalThis.crypto?.subtle) return null;
  const rawStored = await attStorageGet(PESU_ATT_CRED_KEY_NAME);
  if (rawStored) {
    try {
      const rawBytes = Uint8Array.from(atob(rawStored), (c) => c.charCodeAt(0));
      return await crypto.subtle.importKey("raw", rawBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    } catch {
      /* regenerate key below */
    }
  }
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const exported = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  let bin = "";
  for (let i = 0; i < exported.length; i++) bin += String.fromCharCode(exported[i]);
  await attStorageSet(PESU_ATT_CRED_KEY_NAME, btoa(bin));
  return key;
}

function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64) {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function saveLocalCredVault(username, password) {
  if (!username || !password || !globalThis.crypto?.subtle) return;
  try {
    const key = await getOrCreateVaultCryptoKey();
    if (!key) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify({ username, password }));
    const ctBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
    await attStorageSet(PESU_ATT_CRED_VAULT_KEY, {
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(ctBuf)),
    });
  } catch {
    /* keep session working even if WebCrypto storage fails */
  }
}

async function loadLocalCredVault() {
  if (!globalThis.crypto?.subtle) return null;
  const vault = await attStorageGet(PESU_ATT_CRED_VAULT_KEY);
  const rawKey = await attStorageGet(PESU_ATT_CRED_KEY_NAME);
  if (!vault?.iv || !vault?.ct || !rawKey) return null;
  try {
    const key = await crypto.subtle.importKey("raw", base64ToBytes(rawKey), "AES-GCM", false, ["decrypt"]);
    const ptBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64ToBytes(vault.iv) }, key, base64ToBytes(vault.ct));
    const parsed = JSON.parse(new TextDecoder().decode(ptBuf));
    return parsed?.username && parsed?.password ? parsed : null;
  } catch {
    return null;
  }
}

async function clearLocalCredVault() {
  await attStorageRemove([PESU_ATT_CRED_VAULT_KEY, PESU_ATT_CRED_KEY_NAME]);
}

async function setLoginIssue(issue) {
  try {
    await attStorageSet(PESU_ATT_LOGIN_ISSUE_KEY, issue || null);
  } catch {
    /* storage hiccup must not break sign-in */
  }
}

async function clearLoginIssue() {
  await setLoginIssue(null);
}

async function getSavedCredentialUsername() {
  try {
    const creds = await loadLocalCredVault();
    return creds?.username || "";
  } catch {
    return "";
  }
}

async function authenticateMobileCredentials(username, password) {
  const res = await pesuPostForm("/MAcademy/mobile/mobilelogin/auth", {
    userName: username,
    password,
    j_appId: "YES",
    instId: "1,6,7,14,12",
  });
  const data = res.json;
  if (!data?.accessToken || !data?.mobileJsonObject) {
    const msg =
      data?.mobileJsonObject?.errorMessage ||
      data?.statusDescription ||
      data?.message ||
      (res.status === 401 ? "Invalid UserId or Password." : `Sign in failed (${res.status}).`);
    const invalidCredentials = res.status === 401 || /invalid user|invalid password|incorrect/i.test(String(msg));
    return { ok: false, error: msg, invalidCredentials };
  }
  const auth = await persistMobileSession(data);
  return { ok: true, auth };
}

let silentReloginInFlight = null;

async function trySilentRelogin() {
  if (silentReloginInFlight) return silentReloginInFlight;
  silentReloginInFlight = (async () => {
    try {
      const vaultRaw = await attStorageGet(PESU_ATT_CRED_VAULT_KEY);
      const creds = await loadLocalCredVault();
      if (!creds?.username || !creds?.password) {
        if (vaultRaw?.iv || vaultRaw?.ct) {
          await clearLocalCredVault();
          await setLoginIssue({
            invalid: false,
            error: "Saved login data could not be read - enter it once to save again.",
            at: Date.now(),
          });
        }
        return null;
      }
      const loginRes = await authenticateMobileCredentials(creds.username, creds.password);
      if (loginRes.ok && loginRes.auth) {
        await clearLoginIssue();
        return loginRes.auth;
      }
      if (loginRes.invalidCredentials) {
        // The saved password no longer works (changed or reset). Drop it so we
        // stop retrying a known-bad login, and tell the page what happened.
        await clearLocalCredVault();
        await setLoginIssue({
          invalid: true,
          error: "The saved password was rejected. It may have changed - enter the new one once.",
          at: Date.now(),
        });
      } else {
        // Server or network trouble: keep the saved password for the next try.
        await setLoginIssue({
          invalid: false,
          error: loginRes.error || "Could not sign in automatically.",
          at: Date.now(),
        });
      }
      return null;
    } catch (err) {
      await setLoginIssue({
        invalid: false,
        error: "Could not reach PESU Academy. Check your connection and retry.",
        at: Date.now(),
      });
      return null;
    } finally {
      silentReloginInFlight = null;
    }
  })();
  return silentReloginInFlight;
}

let refreshTokenInFlight = null;

async function tryRefreshMobileToken(auth) {
  if (!auth?.refreshToken) return null;
  if (refreshTokenInFlight) return refreshTokenInFlight;
  refreshTokenInFlight = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(PESU_API_ORIGIN + "/MAcademy/mobile/mobilelogin/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "omit",
        body: JSON.stringify({ refreshToken: auth.refreshToken }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (!json?.accessToken) return null;
      const nextAuth = {
        ...auth,
        accessToken: json.accessToken,
        refreshToken: json.refreshToken || auth.refreshToken,
        accessTokenExpiresAt:
          decodeJwtExpMs(json.accessToken) ||
          Date.now() + Number(json.accessTokenExpiryMinutes || 30) * 60 * 1000,
        updatedAt: Date.now(),
      };
      await attStorageSet(PESU_ATT_AUTH_KEY, nextAuth);
      return nextAuth;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      refreshTokenInFlight = null;
    }
  })();
  return refreshTokenInFlight;
}

function isTokenExpiredResponse(res) {
  if (!res) return false;
  if (res.status === 401) return true;
  if (res.json && (Number(res.json.status) === 401 || Number(res.json.statusCode) === 401)) return true;
  const msg = String(res.json?.message || res.json?.statusDescription || res.json?.errorMessage || "");
  if (msg && /token expired|invalid token|unauthorized/i.test(msg)) return true;
  return false;
}

async function callDispatcherAuthenticated(auth, fields) {
  let activeAuth = auth;
  if (!activeAuth?.accessToken) {
    activeAuth = await trySilentRelogin();
    if (!activeAuth?.accessToken) {
      return { expired: true, auth: activeAuth, res: null };
    }
  }
  if (activeAuth.accessTokenExpiresAt && Date.now() >= activeAuth.accessTokenExpiresAt - 15000) {
    const refreshed = (await tryRefreshMobileToken(activeAuth)) || (await trySilentRelogin());
    if (refreshed) activeAuth = refreshed;
  }
  let res = await pesuPostForm("/MAcademy/mobile/dispatcher", fields, { token: activeAuth.accessToken });
  if (isTokenExpiredResponse(res)) {
    const refreshed = (await tryRefreshMobileToken(activeAuth)) || (await trySilentRelogin());
    if (refreshed) {
      activeAuth = refreshed;
      res = await pesuPostForm("/MAcademy/mobile/dispatcher", fields, { token: activeAuth.accessToken });
    }
    if (isTokenExpiredResponse(res)) {
      return { expired: true, auth: activeAuth, res };
    }
  }
  return { expired: false, auth: activeAuth, res };
}

function attCacheKeyFor(auth, batchClassId) {
  const loginId = auth?.user?.loginId || auth?.user?.userId || "default";
  const bc = batchClassId || auth?.user?.batchClass || "default";
  return `${loginId}::${bc}`;
}

async function readAttCacheEntry(cacheKey) {
  const all = (await attStorageGet(PESU_ATT_CACHE_KEY)) || {};
  return all[cacheKey] || null;
}

async function writeAttCacheEntry(cacheKey, updater) {
  const all = (await attStorageGet(PESU_ATT_CACHE_KEY)) || {};
  const next = updater(all[cacheKey] || { fetchedAt: 0, listData: null, subjects: {} });
  next.fetchedAt = Date.now();
  all[cacheKey] = next;
  const keys = Object.keys(all);
  if (keys.length > PESU_ATT_MAX_CACHED_SEMESTERS) {
    keys
      .sort((a, b) => (all[a]?.fetchedAt || 0) - (all[b]?.fetchedAt || 0))
      .slice(0, keys.length - PESU_ATT_MAX_CACHED_SEMESTERS)
      .forEach((k) => delete all[k]);
  }
  await attStorageSet(PESU_ATT_CACHE_KEY, all);
  return next;
}

let loginPasswordInFlight = null;

async function handlePesuAttGetState(request) {
  if (loginPasswordInFlight) {
    try { await loginPasswordInFlight; } catch { /* ignore */ }
  }
  let auth = await attStorageGet(PESU_ATT_AUTH_KEY);
  let vault = await attStorageGet(PESU_ATT_CRED_VAULT_KEY);
  let hasVault = !!(vault?.iv && vault?.ct);
  let issue = (await attStorageGet(PESU_ATT_LOGIN_ISSUE_KEY)) || null;
  let tokenExpired = auth?.accessTokenExpiresAt ? Date.now() >= auth.accessTokenExpiresAt - 10000 : false;

  // Try refresh token first (works for both password and OTP sessions), then
  // fall back to silent password re-login when needed.
  if (auth?.accessToken && tokenExpired) {
    const refreshed = await tryRefreshMobileToken(auth);
    if (refreshed?.accessToken) {
      auth = refreshed;
      tokenExpired = false;
    }
  }

  if (hasVault && (!auth?.accessToken || tokenExpired)) {
    const fresh = await trySilentRelogin();
    if (fresh?.accessToken) auth = fresh;
    tokenExpired = auth?.accessTokenExpiresAt ? Date.now() >= auth.accessTokenExpiresAt - 10000 : false;
    vault = await attStorageGet(PESU_ATT_CRED_VAULT_KEY);
    hasVault = !!(vault?.iv && vault?.ct);
    issue = (await attStorageGet(PESU_ATT_LOGIN_ISSUE_KEY)) || null;
  }

  if (!auth?.accessToken) {
    return {
      ok: true,
      connected: false,
      expired: false,
      credentialsSaved: hasVault,
      credentialsInvalid: !!issue?.invalid,
      loginError: issue?.error || "",
      savedUsername: hasVault ? await getSavedCredentialUsername() : "",
      user: null,
      cached: null,
    };
  }
  const cacheKey = attCacheKeyFor(auth, request?.batchClassId);
  const cached = await readAttCacheEntry(cacheKey);
  return {
    ok: true,
    connected: true,
    expired: tokenExpired && !hasVault,
    canSilentRenew: hasVault,
    credentialsSaved: hasVault,
    credentialsInvalid: !!issue?.invalid,
    loginError: issue?.error || "",
    user: auth.user,
    attMenuId: auth.attMenuId || "11106",
    cached,
  };
}

// Explicit "sign in now with the saved password" request. The page calls this
// after a transient failure or when the session expires, so recovery stays
// automatic instead of falling back to a login form.
async function handlePesuAttAutoLogin() {
  const vault = await attStorageGet(PESU_ATT_CRED_VAULT_KEY);
  if (!(vault?.iv && vault?.ct)) {
    const issue = (await attStorageGet(PESU_ATT_LOGIN_ISSUE_KEY)) || null;
    return {
      ok: false,
      code: "NO_CREDENTIALS",
      credentialsSaved: false,
      credentialsInvalid: !!issue?.invalid,
      error: issue?.error || "No saved password yet.",
    };
  }
  const auth = await trySilentRelogin();
  if (auth?.accessToken) {
    return { ok: true, connected: true, credentialsSaved: true, user: auth.user, attMenuId: auth.attMenuId };
  }
  const nowVault = await attStorageGet(PESU_ATT_CRED_VAULT_KEY);
  const issue = (await attStorageGet(PESU_ATT_LOGIN_ISSUE_KEY)) || null;
  return {
    ok: false,
    credentialsSaved: !!(nowVault?.iv && nowVault?.ct),
    credentialsInvalid: !!issue?.invalid,
    error: issue?.error || "Automatic sign-in failed.",
  };
}

async function handlePesuAttLoginPassword(request) {
  const run = (async () => {
    const username = String(request?.username || "").trim();
    const password = String(request?.password || "");
    const fromWebsiteHook = !!request?.fromWebsiteHook;
    if (!username || !password) {
      return { ok: false, error: "Please enter both SRN/Username and password." };
    }
    const out = await authenticateMobileCredentials(username, password);
    if (!out.ok) {
      // Passive website-login capture must never wipe an existing working vault
      // or mark saved credentials invalid (e.g., autofill glitch, typo, or
      // non-SRN login on the website form).
      if (out.invalidCredentials && !fromWebsiteHook) {
        const saved = await loadLocalCredVault();
        const sameUser =
          !saved?.username || saved.username.trim().toLowerCase() === username.trim().toLowerCase();
        if (sameUser) {
          await clearLocalCredVault();
          await setLoginIssue({
            invalid: true,
            error: out.error || "PESU rejected that password.",
            at: Date.now(),
          });
        }
      }
      return { ok: false, error: out.error, invalidCredentials: !!out.invalidCredentials };
    }
    // Save once, reuse forever (unless the user explicitly logs out).
    await saveLocalCredVault(username, password);
    await clearLoginIssue();
    const auth = out.auth;
    return {
      ok: true,
      connected: true,
      expired: false,
      credentialsSaved: true,
      user: auth.user,
      attMenuId: auth.attMenuId,
    };
  })();
  loginPasswordInFlight = run;
  try {
    return await run;
  } finally {
    if (loginPasswordInFlight === run) loginPasswordInFlight = null;
  }
}

async function handlePesuAttLoginAndPrefetch(request) {
  const loginRes = await handlePesuAttLoginPassword(request);
  if (!loginRes.ok) return loginRes;
  await handlePesuAttFetchAllReports({
    batchClassId: loginRes.user?.batchClass || "",
    semIndexVal: 0,
    forceRefresh: true,
  });
  return loginRes;
}

async function handlePesuAttOtpSend(request) {
  const value = String(request?.value || "").trim();
  const loginType = String(request?.loginType || (/^\S+@\S+$/.test(value) ? "2" : "1"));
  if (!value) return { ok: false, error: "Please enter your mobile number or email." };

  const capRes = await pesuPostForm("/MAcademy/authUser/generateLoginCaptcha", {}, { includeCookies: true });
  const captcha = capRes.json?.CAPTCHA;
  if (!captcha) {
    return { ok: false, error: "Could not obtain login captcha from PESU Academy." };
  }

  const sendRes = await pesuPostForm(
    "/MAcademy/authUser/sendLoginOtpFourDigitOtp",
    {
      getValue: value,
      generateCaptcha: captcha,
      enteredCaptcha: captcha,
      loginType,
    },
    { includeCookies: true }
  );
  const body = sendRes.json;
  if (sendRes.status !== 200 || (body && body.status && Number(body.status) >= 400)) {
    return { ok: false, error: body?.message || `Failed to send OTP (${sendRes.status}).` };
  }
  return {
    ok: true,
    loginType,
    message: body?.message || "OTP sent. Enter the 4-character code.",
  };
}

async function handlePesuAttOtpVerify(request) {
  const value = String(request?.value || "").trim();
  const otp = String(request?.otp || "").trim().toUpperCase();
  const loginType = String(request?.loginType || (/^\S+@\S+$/.test(value) ? "2" : "1"));
  if (!value || !otp) return { ok: false, error: "Please enter both mobile/email and the 4-character OTP." };
  if (!/^[A-Z0-9]{4}$/.test(otp)) return { ok: false, error: "Please enter the 4-character OTP." };

  const res = await pesuPostForm(
    "/MAcademy/authUser/verifyLoginOtp",
    { getValue: value, loginType, enteredOtp: otp },
    { includeCookies: true }
  );
  const data = res.json;
  const body = data && typeof data === "object" ? data : {};
  const token = body.accessToken || body.token || body.data?.accessToken || "";
  const mobile = body.mobileJsonObject || body.data?.mobileJsonObject || null;
  if (!token || !mobile) {
    const plain = !data && res.text && res.text.length < 200 ? res.text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
    const msg =
      body.mobileJsonObject?.errorMessage ||
      body.otpMessage ||
      body.valueMessage ||
      body.captchaMessage ||
      body.statusDescription ||
      body.message ||
      plain ||
      (res.status === 400 || res.status === 401
        ? "That OTP did not work. Check the code, or send a new OTP and try again."
        : "Could not verify the OTP. Please try again.");
    return { ok: false, error: msg };
  }
  const auth = await persistMobileSession({ ...body, accessToken: token, mobileJsonObject: mobile });
  await clearLoginIssue();
  return { ok: true, connected: true, expired: false, user: auth.user, attMenuId: auth.attMenuId };
}

async function resolveActiveAuth() {
  if (loginPasswordInFlight) {
    try { await loginPasswordInFlight; } catch { /* ignore */ }
  }
  let auth = await attStorageGet(PESU_ATT_AUTH_KEY);
  const expired = auth?.accessTokenExpiresAt ? Date.now() >= auth.accessTokenExpiresAt - 10000 : false;
  if (auth?.accessToken && expired) {
    const refreshed = await tryRefreshMobileToken(auth);
    if (refreshed?.accessToken) return refreshed;
  }
  if (!auth?.accessToken || expired) {
    const relogged = await trySilentRelogin();
    if (relogged?.accessToken) return relogged;
  }
  return auth;
}

async function handlePesuAttLogout() {
  await attStorageRemove([PESU_ATT_AUTH_KEY, PESU_ATT_CACHE_KEY]);
  await clearLocalCredVault();
  await clearLoginIssue();
  return { ok: true };
}

async function fetchAttendanceListInternal(auth, batchClassId, semIndexVal) {
  const bc = batchClassId ? String(batchClassId) : auth.user?.batchClass;
  if (!bc) return { ok: false, error: "Missing batchClassId." };
  const menuCandidates = Array.from(new Set([auth.attMenuId, "11106", "11100"].filter(Boolean)));
  let activeAuth = auth;
  let lastRes = null;

  for (const menuId of menuCandidates) {
    const call = await callDispatcherAuthenticated(activeAuth, {
      action: 18,
      mode: 6,
      batchClassId: bc,
      semIndexVal: semIndexVal ?? 0,
      randomNum: Math.random().toFixed(6),
      menuId,
    });
    activeAuth = call.auth;
    if (call.expired) {
      return { ok: false, code: "SESSION_EXPIRED", error: "Session expired. Please sign in again to sync." };
    }
    lastRes = call.res;
    if (lastRes?.json && Array.isArray(lastRes.json.ATTENDANCE_LIST)) {
      if (menuId !== activeAuth.attMenuId) {
        activeAuth = { ...activeAuth, attMenuId: menuId };
        await attStorageSet(PESU_ATT_AUTH_KEY, activeAuth);
      }
      return { ok: true, auth: activeAuth, data: lastRes.json };
    }
  }
  const msg = lastRes?.json?.message || `Unexpected response fetching attendance list (${lastRes?.status || "?"}).`;
  return { ok: false, error: msg };
}

async function fetchSubjectReportInternal(auth, { subjectId, batchClassId, classBatchSectionId, idType, subjectInfo }) {
  const bc = batchClassId ? String(batchClassId) : auth.user?.batchClass;
  const cbs = classBatchSectionId ? String(classBatchSectionId) : auth.user?.classBatchSection;
  const menuId = auth.attMenuId || "11106";
  const call = await callDispatcherAuthenticated(auth, {
    action: 18,
    mode: 16,
    subjectId,
    batchClassId: bc,
    classBatchSectionId: cbs || "",
    idType: idType ?? 1,
    subjectInfo: subjectInfo || "",
    randomNum: Math.random().toFixed(6),
    menuId,
  });
  if (call.expired) {
    return { ok: false, code: "SESSION_EXPIRED", error: "Session expired. Please sign in again to sync." };
  }
  if (!Array.isArray(call.res?.json)) {
    const msg = call.res?.json?.message || `Failed to load detailed report (${call.res?.status || "?"}).`;
    return { ok: false, error: msg };
  }
  return { ok: true, rows: call.res.json };
}

async function handlePesuAttFetchList(request) {
  const auth = await resolveActiveAuth();
  const cacheKey = attCacheKeyFor(auth, request?.batchClassId);
  const cached = await readAttCacheEntry(cacheKey);
  if (!auth?.accessToken) {
    return { ok: false, code: "NOT_CONNECTED", error: "Not signed in.", cached };
  }
  if (!request?.forceRefresh && cached?.listData && Date.now() - cached.fetchedAt < PESU_ATT_CACHE_TTL_MS) {
    return { ok: true, listData: cached.listData, subjects: cached.subjects || {}, fetchedAt: cached.fetchedAt, fromCache: true };
  }
  const out = await fetchAttendanceListInternal(auth, request?.batchClassId, request?.semIndexVal);
  if (!out.ok) {
    return { ...out, cached };
  }
  const nextCache = await writeAttCacheEntry(cacheKey, (prev) => ({
    ...prev,
    listData: out.data,
  }));
  return { ok: true, listData: out.data, subjects: nextCache.subjects || {}, fetchedAt: nextCache.fetchedAt };
}

async function handlePesuAttFetchSubjectReport(request) {
  const auth = await resolveActiveAuth();
  const cacheKey = attCacheKeyFor(auth, request?.batchClassId);
  const cached = await readAttCacheEntry(cacheKey);
  const sidKey = String(request?.subjectId || "");
  if (!sidKey) return { ok: false, error: "Missing subjectId." };
  if (!auth?.accessToken) {
    return { ok: false, code: "NOT_CONNECTED", error: "Not signed in.", rows: cached?.subjects?.[sidKey] || null };
  }
  if (!request?.forceRefresh && cached?.subjects?.[sidKey] && Date.now() - cached.fetchedAt < PESU_ATT_CACHE_TTL_MS) {
    return { ok: true, rows: cached.subjects[sidKey], fetchedAt: cached.fetchedAt, fromCache: true };
  }
  const out = await fetchSubjectReportInternal(auth, request);
  if (!out.ok) {
    return { ...out, rows: cached?.subjects?.[sidKey] || null };
  }
  const nextCache = await writeAttCacheEntry(cacheKey, (prev) => ({
    ...prev,
    subjects: { ...(prev.subjects || {}), [sidKey]: out.rows },
  }));
  return { ok: true, rows: out.rows, fetchedAt: nextCache.fetchedAt };
}

async function handlePesuAttFetchAllReports(request) {
  const auth = await resolveActiveAuth();
  const cacheKey = attCacheKeyFor(auth, request?.batchClassId);
  const cached = await readAttCacheEntry(cacheKey);
  if (!auth?.accessToken) {
    return { ok: false, code: "NOT_CONNECTED", error: "Not signed in.", cached };
  }
  const listOut = await fetchAttendanceListInternal(auth, request?.batchClassId, request?.semIndexVal);
  if (!listOut.ok) {
    return { ...listOut, cached };
  }
  const activeAuth = listOut.auth;
  const listData = listOut.data;
  const subjectsList = listData.ATTENDANCE_LIST || [];
  const studentSubjects = listData.STUDENT_SUBJECTS || [];
  const reports = {};

  await Promise.all(
    subjectsList.map(async (subj) => {
      const match = studentSubjects.find((s) => String(s.SubjectId) === String(subj.SubjectId));
      const rep = await fetchSubjectReportInternal(activeAuth, {
        subjectId: subj.SubjectId,
        batchClassId: match?.BatchClassId || request?.batchClassId || activeAuth.user?.batchClass,
        classBatchSectionId: match?.ClassBatchSectionId || activeAuth.user?.classBatchSection,
        idType: subj.IdType ?? 1,
        subjectInfo: `${subj.SubjectCode || ""} - ${subj.SubjectName || ""}`,
      });
      if (rep.ok) {
        reports[String(subj.SubjectId)] = rep.rows;
      }
    })
  );

  const nextCache = await writeAttCacheEntry(cacheKey, (prev) => ({
    ...prev,
    listData,
    subjects: { ...(prev.subjects || {}), ...reports },
  }));
  return {
    ok: true,
    listData: nextCache.listData,
    subjects: nextCache.subjects,
    fetchedAt: nextCache.fetchedAt,
  };
}