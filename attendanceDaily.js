// Day-to-day attendance calendar & automatic website-login sync for PESU Academy.
// Places an interactive monthly calendar directly below the My Attendance table:
// clicking any date displays that day's classes across all subjects by time slot.
(function () {
  "use strict";

  if (window.__pesuDailyAttendance) return;
  window.__pesuDailyAttendance = true;

  const DAILY_COL_ATTR = "data-pesu-daily";
  const DAILY_DETAIL_ATTR = "data-pesu-daily-detail";
  const CAL_WRAP_ID = "pesu-daily-cal-wrap";
  const STYLE_ID = "pesu-daily-att-styles";

  const IST_OFFSET_MS = 330 * 60 * 1000;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const FULL_MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  const state = {
    connected: false,
    expired: false,
    user: null,
    batchClassId: "",
    semIndexVal: 0,
    listData: null,
    reportsBySubjectId: {},
    fetchedAt: 0,
    loading: false,
    error: "",
    authOpen: false,
    authTab: "password",
    otpSent: false,
    otpStatus: "",
    otpValue: "", // mobile/email typed before the panel rebuilds
    otpCode: "", // 4-digit code typed so far
    otpLoginType: "", // "1" mobile, "2" email, as used by the send call
    credentialsSaved: false,
    credentialsInvalid: false,
    loginError: "",
    savedUsername: "",
    autoPrompted: false, // the form was opened once by itself this page load
    retryingAuth: false,
    calYear: null,
    calMonth: null, // 0..11
    selectedDateKey: "", // YYYY-MM-DD (IST)
    userPickedDate: false,
    dayFilter: "all", // "all" | "absent" | "present"
    simDays: 1, // 1 | 2 | 3
    expandedSubjectId: null,
    subjectFilter: {},
  };

  /* ───────────── messaging & formatting helpers ───────────── */

  function sendMsg(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, error: "No response from background worker." });
        });
      } catch (err) {
        resolve({ ok: false, error: err.message || String(err) });
      }
    });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function normCode(v) {
    return String(v || "").replace(/\s+/g, "").trim().toUpperCase();
  }

  function normName(v) {
    return String(v || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function istTodayParts() {
    const d = new Date(Date.now() + IST_OFFSET_MS);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const day = d.getUTCDate();
    return {
      year: y,
      month: m,
      day,
      key: `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    };
  }

  function formatIstDate(ms) {
    const num = Number(ms);
    if (!Number.isFinite(num) || num <= 0) return { key: "0000-00-00", label: "Unknown date", year: 0, month: 0, day: 0 };
    const d = new Date(num + IST_OFFSET_MS);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const day = d.getUTCDate();
    const dow = DAYS[d.getUTCDay()];
    const key = `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const label = `${dow}, ${String(day).padStart(2, "0")} ${MONTHS[m]} ${y}`;
    return { key, label, year: y, month: m, day };
  }

  function labelFromDateKey(dateKey) {
    const m = String(dateKey || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return dateKey || "Select a date";
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10) - 1;
    const d = parseInt(m[3], 10);
    const dow = DAYS[new Date(Date.UTC(y, mo, d)).getUTCDay()];
    return `${dow}, ${String(d).padStart(2, "0")} ${MONTHS[mo]} ${y}`;
  }

  function formatTime12(hms) {
    const m = String(hms || "").trim().match(/^(\d{1,2}):(\d{2})/);
    if (!m) return String(hms || "").trim();
    let h = parseInt(m[1], 10);
    const min = m[2];
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${h}:${min} ${ampm}`;
  }

  function formatSlotRange(startTime, endTime) {
    const s = formatTime12(startTime);
    const e = formatTime12(endTime);
    if (s && e) return `${s} – ${e}`;
    return s || e || "Class";
  }

  function formatRelativeTime(ts) {
    if (!ts) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "just now";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  }

  function statusInfo(statusNum) {
    const n = Number(statusNum);
    if (n === 1) return { kind: "present", label: "Present" };
    if (n === 2) return { kind: "absent", label: "Absent" };
    return { kind: "other", label: `Status ${n || "?"}` };
  }

  /* ───────────── website login auto-sync hook ───────────── */

  let lastCredSig = "";
  let lastCredAt = 0;

  function maybeCaptureWebsiteLogin() {
    const userEl =
      document.getElementById("j_scriptusername") ||
      document.getElementById("j_username") ||
      document.querySelector('input[name="j_username"]');
    const passEl =
      document.getElementById("j_password") ||
      document.getElementById("j_scriptpassword") ||
      document.querySelector('input[name="j_password"]');
    if (!userEl || !passEl) return;

    const username = String(userEl.value || "").trim();
    const password = String(passEl.value || "");
    if (!username || !password) return;

    const sig = `${username}\0${password}`;
    const now = Date.now();
    if (sig === lastCredSig && now - lastCredAt < 3000) return;
    lastCredSig = sig;
    lastCredAt = now;

    // Background worker authenticates against /MAcademy, saves local encrypted vault for 30-min auto-renewal,
    // and prefetches day-to-day attendance while the page navigates to the student dashboard.
    sendMsg({ action: "PESU_ATT_LOGIN_AND_PREFETCH", username, password, remember: true, fromWebsiteHook: true });
  }

  let loginHooked = false;
  function attachWebsiteLoginHook() {
    if (loginHooked) return;
    const passEl =
      document.getElementById("j_password") ||
      document.getElementById("j_scriptpassword") ||
      document.querySelector('input[name="j_password"]');
    if (!passEl) return;
    loginHooked = true;

    // Pre-wake MV3 service worker so credentials dispatch before document.forms[0].submit() navigates
    sendMsg({ action: "PESU_ATT_PING" });

    const btnSel = '[id*="j_spring_security_check"], [id^="postloginform"], button[type="submit"], input[type="submit"], button.btn-primary';
    const captureIfSubmitBtn = (e) => {
      const btn = e.target && e.target.closest ? e.target.closest(btnSel) : null;
      if (btn) maybeCaptureWebsiteLogin();
    };
    document.addEventListener("pointerdown", captureIfSubmitBtn, true);
    document.addEventListener("click", captureIfSubmitBtn, true);
    document.addEventListener(
      "submit",
      (e) => {
        if (e.target && e.target.querySelector && e.target.querySelector('input[name="j_password"], #j_password, #j_scriptpassword')) {
          maybeCaptureWebsiteLogin();
        }
      },
      true
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (
          e.key === "Enter" &&
          (e.target?.id === "j_password" ||
            e.target?.id === "j_scriptpassword" ||
            e.target?.name === "j_password" ||
            e.target?.id === "j_scriptusername" ||
            e.target?.id === "j_username")
        ) {
          maybeCaptureWebsiteLogin();
        }
      },
      true
    );
  }

  /* ───────────── page / table detection ───────────── */

  function findAttendanceContext() {
    const semSelect = document.getElementById("semesters");
    const container = document.getElementById("studentAttendanceSemester");
    let table = container ? container.querySelector("table") : null;

    if (!table) {
      const tbody = document.getElementById("subjetInfo");
      if (tbody) table = tbody.closest("table");
    }
    if (!table) {
      for (const candidate of document.querySelectorAll("table")) {
        if (candidate.parentElement && candidate.parentElement.closest("table")) continue;
        const headerRow = candidate.querySelector("thead tr") || candidate.rows[0];
        if (!headerRow) continue;
        const txt = Array.from(headerRow.cells)
          .map((c) => normName(c.textContent))
          .join("|");
        if (
          (txt.includes("course code") || txt.includes("subject")) &&
          (txt.includes("total class") || txt.includes("percentage"))
        ) {
          table = candidate;
          break;
        }
      }
    }

    const batchClassId = semSelect && semSelect.value ? String(semSelect.value).trim() : "";
    const semIndexVal = semSelect && semSelect.selectedIndex >= 0 ? semSelect.selectedIndex : 0;
    return { semSelect, container, table, batchClassId, semIndexVal };
  }

  function headerIndices(headerRow) {
    const cells = Array.from(headerRow.cells);
    let codeIdx = -1;
    let nameIdx = -1;
    for (let i = 0; i < cells.length; i++) {
      const t = normName(cells[i].textContent);
      if (t.includes("course code") || t.includes("subject code")) codeIdx = i;
      else if (t.includes("course name") || t.includes("subject name")) nameIdx = i;
    }
    return { codeIdx, nameIdx };
  }

  function findSubjectMatch(codeText, nameText) {
    const list = state.listData?.ATTENDANCE_LIST || [];
    if (!list.length) return null;
    const cNorm = normCode(codeText);
    const nNorm = normName(nameText);

    if (cNorm) {
      const byCode = list.find((s) => normCode(s.SubjectCode) === cNorm);
      if (byCode) return byCode;
    }
    if (nNorm) {
      const byName = list.find((s) => normName(s.SubjectName) === nNorm);
      if (byName) return byName;
    }
    return null;
  }

  function studentMetaForSubject(subjectId) {
    const arr = state.listData?.STUDENT_SUBJECTS || [];
    return arr.find((s) => String(s.SubjectId) === String(subjectId)) || null;
  }

  /* ───────────── styling ───────────── */

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .pesu-da-meta {
        font-size: 12px;
        color: #64748b;
      }
      html.pesu-dark-mode .pesu-da-meta {
        color: #9a9c9e;
      }
      .pesu-da-btn {
        padding: 4px 10px;
        border-radius: 4px;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #0f172a;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        line-height: 1.4;
      }
      .pesu-da-btn:hover { background: #f1f5f9; }
      .pesu-da-btn-primary {
        background: #1d4ed8;
        border-color: #1d4ed8;
        color: #ffffff;
      }
      .pesu-da-btn-primary:hover { background: #1e40af; }
      .pesu-da-btn-active {
        background: #0f172a;
        border-color: #0f172a;
        color: #ffffff;
      }
      html.pesu-dark-mode .pesu-da-btn {
        background: #2b2d32;
        border-color: #3f4249;
        color: #e7e6e1;
      }
      html.pesu-dark-mode .pesu-da-btn:hover { background: #363940; }
      html.pesu-dark-mode .pesu-da-btn-primary {
        background: #d3a963;
        border-color: #d3a963;
        color: #191a1c;
      }
      html.pesu-dark-mode .pesu-da-btn-primary:hover { background: #e0b872; }
      html.pesu-dark-mode .pesu-da-btn-active {
        background: #e7e6e1;
        border-color: #e7e6e1;
        color: #191a1c;
      }
      .pesu-da-error {
        margin-top: 8px;
        padding: 6px 10px;
        border-radius: 4px;
        background: #fef2f2;
        border: 1px solid #fecaca;
        color: #b91c1c;
        font-size: 12px;
      }
      html.pesu-dark-mode .pesu-da-error {
        background: #3a1f22;
        border-color: #7f1d1d;
        color: #fca5a5;
      }
      .pesu-da-auth {
        margin-top: 10px;
        padding-top: 10px;
        border-top: 1px solid #e2e8f0;
      }
      html.pesu-dark-mode .pesu-da-auth { border-top-color: #34363b; }
      .pesu-da-tabs {
        display: flex;
        gap: 6px;
        margin-bottom: 10px;
      }
      .pesu-da-form {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 8px;
      }
      .pesu-da-field {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .pesu-da-field label {
        font-size: 11px;
        font-weight: 500;
        color: #475569;
        margin: 0;
      }
      html.pesu-dark-mode .pesu-da-field label { color: #a9a8a2; }
      .pesu-da-field input {
        padding: 5px 8px;
        border: 1px solid #cbd5e1;
        border-radius: 4px;
        background: #ffffff;
        color: #0f172a;
        font-size: 12.5px;
        min-width: 170px;
      }
      html.pesu-dark-mode .pesu-da-field input {
        background: #191a1c;
        border-color: #3f4249;
        color: #e7e6e1;
      }
      .pesu-da-note {
        margin-top: 6px;
        font-size: 11.5px;
        color: #64748b;
      }
      html.pesu-dark-mode .pesu-da-note { color: #9a9c9e; }
      .pesu-da-title {
        font-weight: 600;
        font-size: 13px;
        color: inherit;
      }
      .pesu-da-top {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px 12px;
      }
      .pesu-da-title-wrap {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .pesu-da-drawer {
        padding: 10px 14px;
        background: #f8fafc;
        border-top: 1px solid #e2e8f0;
      }
      html.pesu-dark-mode .pesu-da-drawer {
        background: #1d1e22;
        border-top-color: #34363b;
      }
      .pesu-da-drawer-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 8px;
      }
      .pesu-da-chips {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
      .pesu-da-chip {
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 600;
      }
      .pesu-da-chip-p { background: #dcfce7; color: #166534; }
      .pesu-da-chip-a { background: #fee2e2; color: #991b1b; }
      html.pesu-dark-mode .pesu-da-chip-p { background: #143622; color: #86efac; }
      html.pesu-dark-mode .pesu-da-chip-a { background: #3f1519; color: #fca5a5; }
      .pesu-da-days {
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 320px;
        overflow-y: auto;
      }
      .pesu-da-day-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 12px;
        padding: 6px 10px;
        border: 1px solid #e2e8f0;
        border-radius: 5px;
        background: #ffffff;
      }
      html.pesu-dark-mode .pesu-da-day-row {
        background: #24262b;
        border-color: #34363b;
      }
      .pesu-da-day-date {
        min-width: 132px;
        font-size: 12px;
        font-weight: 600;
        color: #334155;
      }
      html.pesu-dark-mode .pesu-da-day-date { color: #e7e6e1; }
      .pesu-da-slots {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        flex: 1;
      }
      .pesu-da-slot {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 8px;
        border-radius: 4px;
        font-size: 11.5px;
        border: 1px solid #e2e8f0;
        background: #f8fafc;
        color: #1e293b;
      }
      .pesu-da-slot-present {
        border-color: #bbf7d0;
        background: #f0fdf4;
        color: #166534;
      }
      .pesu-da-slot-absent {
        border-color: #fecaca;
        background: #fef2f2;
        color: #991b1b;
        font-weight: 600;
      }
      html.pesu-dark-mode .pesu-da-slot {
        background: #1b1c20;
        border-color: #34363b;
        color: #e7e6e1;
      }
      html.pesu-dark-mode .pesu-da-slot-present {
        border-color: #166534;
        background: #11291b;
        color: #86efac;
      }
      html.pesu-dark-mode .pesu-da-slot-absent {
        border-color: #991b1b;
        background: #331317;
        color: #fca5a5;
      }
      .pesu-da-badge-expired {
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        background: #fef3c7;
        color: #92400e;
      }
      html.pesu-dark-mode .pesu-da-badge-expired {
        background: #422e12;
        color: #fcd34d;
      }

      /* ─── Below-table Calendar + Day View ─── */
      #${CAL_WRAP_ID} {
        margin-top: 16px;
        padding: 14px;
        border: 1px solid #d9e1ea;
        border-radius: 8px;
        background: #f8fafc;
        color: #1e293b;
      }
      html.pesu-dark-mode #${CAL_WRAP_ID} {
        background: #212226;
        border-color: #34363b;
        color: #e7e6e1;
      }
      .pesu-cal-layout {
        display: grid;
        grid-template-columns: minmax(290px, 1.15fr) minmax(280px, 1fr);
        gap: 16px;
        align-items: start;
      }
      @media (max-width: 820px) {
        .pesu-cal-layout { grid-template-columns: 1fr; }
      }
      .pesu-cal-box, .pesu-cal-daybox {
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 6px;
        padding: 12px;
      }
      html.pesu-dark-mode .pesu-cal-box,
      html.pesu-dark-mode .pesu-cal-daybox {
        background: #191a1c;
        border-color: #34363b;
      }
      .pesu-cal-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 10px;
      }
      .pesu-cal-nav {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .pesu-cal-month {
        font-size: 14px;
        font-weight: 600;
        min-width: 120px;
        text-align: center;
      }
      .pesu-cal-weekdays, .pesu-cal-grid {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        gap: 4px;
      }
      .pesu-cal-wday {
        text-align: center;
        font-size: 11px;
        font-weight: 600;
        color: #64748b;
        padding: 4px 0;
      }
      html.pesu-dark-mode .pesu-cal-wday { color: #9a9c9e; }
      .pesu-cal-cell {
        position: relative;
        min-height: 52px;
        padding: 5px 4px;
        border: 1px solid #e2e8f0;
        border-radius: 5px;
        background: #ffffff;
        color: #0f172a;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        justify-content: space-between;
        cursor: pointer;
        text-align: left;
      }
      .pesu-cal-cell:hover { background: #f1f5f9; }
      .pesu-cal-cell-empty {
        border: 1px solid transparent;
        background: transparent;
        cursor: default;
        min-height: 52px;
      }
      .pesu-cal-cell-muted { opacity: 0.6; }
      .pesu-cal-cell-present {
        background: #f0fdf4;
        border-color: #bbf7d0;
      }
      .pesu-cal-cell-absent {
        background: #fef2f2;
        border-color: #fecaca;
      }
      .pesu-cal-cell-mixed {
        background: #fffbeb;
        border-color: #fde68a;
      }
      .pesu-cal-cell-selected {
        outline: 2px solid #1d4ed8;
        outline-offset: -1px;
      }
      .pesu-cal-cell-today { border-color: #1d4ed8; }
      .pesu-cal-today-tag {
        font-size: 9px;
        font-weight: 700;
        line-height: 1.1;
        color: #1d4ed8;
        white-space: nowrap;
      }
      html.pesu-dark-mode .pesu-cal-cell-today { border-color: #d3a963; }
      html.pesu-dark-mode .pesu-cal-today-tag { color: #d3a963; }
      html.pesu-dark-mode .pesu-cal-cell {
        background: #212226;
        border-color: #34363b;
        color: #e7e6e1;
      }
      html.pesu-dark-mode .pesu-cal-cell:hover { background: #2b2d32; }
      html.pesu-dark-mode .pesu-cal-cell-present {
        background: #12291c;
        border-color: #166534;
      }
      html.pesu-dark-mode .pesu-cal-cell-absent {
        background: #331317;
        border-color: #991b1b;
      }
      html.pesu-dark-mode .pesu-cal-cell-mixed {
        background: #33270d;
        border-color: #92400e;
      }
      html.pesu-dark-mode .pesu-cal-cell-selected {
        outline: 2px solid #d3a963;
      }
      .pesu-cal-dnum {
        font-size: 12px;
        font-weight: 600;
        line-height: 1;
      }
      .pesu-cal-dots {
        font-size: 10px;
        font-weight: 600;
        line-height: 1.2;
        white-space: nowrap;
      }
      .pesu-cal-dots-p { color: #166534; }
      .pesu-cal-dots-a { color: #991b1b; }
      .pesu-cal-dots-m { color: #92400e; }
      html.pesu-dark-mode .pesu-cal-dots-p { color: #86efac; }
      html.pesu-dark-mode .pesu-cal-dots-a { color: #fca5a5; }
      html.pesu-dark-mode .pesu-cal-dots-m { color: #fcd34d; }
      .pesu-cal-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-top: 8px;
        font-size: 11px;
        color: #64748b;
      }
      html.pesu-dark-mode .pesu-cal-legend { color: #9a9c9e; }
      .pesu-cal-dot-swatch {
        display: inline-block;
        width: 9px;
        height: 9px;
        border-radius: 2px;
        margin-right: 4px;
        vertical-align: middle;
      }
      .pesu-day-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-height: 360px;
        overflow-y: auto;
      }
      .pesu-day-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 5px;
        border: 1px solid #e2e8f0;
        background: #f8fafc;
      }
      html.pesu-dark-mode .pesu-day-item {
        background: #212226;
        border-color: #34363b;
      }
      .pesu-day-item-main {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .pesu-day-time {
        font-size: 11.5px;
        font-weight: 600;
        color: #475569;
      }
      html.pesu-dark-mode .pesu-day-time { color: #9a9c9e; }
      .pesu-day-subj {
        font-size: 13px;
        font-weight: 600;
        color: #0f172a;
      }
      html.pesu-dark-mode .pesu-day-subj { color: #e7e6e1; }
      .pesu-day-desc {
        font-size: 11.5px;
        color: #64748b;
      }
      html.pesu-dark-mode .pesu-day-desc { color: #9a9c9e; }
      .pesu-day-status {
        flex: 0 0 auto;
        padding: 3px 9px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 600;
      }
      .pesu-day-status-p { background: #dcfce7; color: #166534; }
      .pesu-day-status-a { background: #fee2e2; color: #991b1b; }
      html.pesu-dark-mode .pesu-day-status-p { background: #143622; color: #86efac; }
      html.pesu-dark-mode .pesu-day-status-a { background: #3f1519; color: #fca5a5; }

      /* --- Insights & Skip Calculator --- */
      .pesu-ins-wrap {
        margin-bottom: 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .pesu-ins-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
        gap: 8px;
      }
      .pesu-ins-card {
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 6px;
        padding: 9px 11px;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      html.pesu-dark-mode .pesu-ins-card {
        background: #191a1c;
        border-color: #34363b;
      }
      .pesu-ins-label {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.03em;
        color: #64748b;
      }
      html.pesu-dark-mode .pesu-ins-label { color: #9a9c9e; }
      .pesu-ins-val {
        font-size: 15px;
        font-weight: 700;
        color: #0f172a;
      }
      html.pesu-dark-mode .pesu-ins-val { color: #e7e6e1; }
      .pesu-ins-sub {
        font-size: 11.5px;
        color: #475569;
        line-height: 1.35;
      }
      html.pesu-dark-mode .pesu-ins-sub { color: #a9a8a2; }
      .pesu-sim-box {
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 6px;
        padding: 10px 12px;
      }
      html.pesu-dark-mode .pesu-sim-box {
        background: #191a1c;
        border-color: #34363b;
      }
      .pesu-sim-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 8px;
      }
      .pesu-sim-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 4px 8px;
        border-radius: 4px;
        font-size: 11.5px;
        border: 1px solid #e2e8f0;
        background: #f8fafc;
        color: #1e293b;
      }
      .pesu-sim-pill-warn {
        border-color: #fde68a;
        background: #fffbeb;
        color: #92400e;
      }
      .pesu-sim-pill-danger {
        border-color: #fecaca;
        background: #fef2f2;
        color: #991b1b;
        font-weight: 600;
      }
      html.pesu-dark-mode .pesu-sim-pill {
        background: #212226;
        border-color: #34363b;
        color: #e7e6e1;
      }
      html.pesu-dark-mode .pesu-sim-pill-warn {
        border-color: #92400e;
        background: #33270d;
        color: #fcd34d;
      }
      html.pesu-dark-mode .pesu-sim-pill-danger {
        border-color: #991b1b;
        background: #331317;
        color: #fca5a5;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ───────────── day-index construction ───────────── */

  function buildRecordsByDateMap() {
    const map = new Map(); // dateKey -> Array<slotWithCourse>
    const subjects = state.listData?.ATTENDANCE_LIST || [];
    for (const s of subjects) {
      const rows = state.reportsBySubjectId[String(s.SubjectId)] || [];
      for (const r of rows) {
        const { key } = formatIstDate(r.DateOfAttendance);
        if (key === "0000-00-00") continue;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push({
          ...r,
          _courseCode: s.SubjectCode || "",
          _courseName: s.SubjectName || "",
          _subjectId: s.SubjectId,
        });
      }
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => String(a.StartTime || "").localeCompare(String(b.StartTime || "")));
    }
    return map;
  }

  function ensureSelectedCalendarPosition(byDate) {
    const keys = Array.from(byDate.keys()).sort();
    const today = istTodayParts();
    if (!state.selectedDateKey || (!state.userPickedDate && !byDate.has(state.selectedDateKey))) {
      // Open on today's date, not on the latest day that has class records.
      state.selectedDateKey = today.key || (keys.length ? keys[keys.length - 1] : "");
    }
    if (state.calYear === null || state.calMonth === null) {
      const refKey = state.selectedDateKey || (keys.length ? keys[keys.length - 1] : today.key);
      const m = refKey.match(/^(\d{4})-(\d{2})-/);
      if (m) {
        state.calYear = parseInt(m[1], 10);
        state.calMonth = parseInt(m[2], 10) - 1;
      } else {
        state.calYear = today.year;
        state.calMonth = today.month;
      }
    }
  }

  /* ───────────── insights, cadence & what-if simulator ───────────── */

  function computeSubjectCadence(rows) {
    if (!Array.isArray(rows) || !rows.length) {
      return { totalHours: 0, uniqueDays: 0, avgHoursPerDay: 0, typicalBlock: 1 };
    }
    const dayCounts = new Map(); // dateKey -> count
    for (const r of rows) {
      const info = formatIstDate(r.DateOfAttendance);
      if (info.key === "0000-00-00") continue;
      dayCounts.set(info.key, (dayCounts.get(info.key) || 0) + 1);
    }
    const uniqueDays = dayCounts.size;
    const totalHours = rows.length;
    const avgHoursPerDay = uniqueDays > 0 ? totalHours / uniqueDays : 0;

    const freq = new Map();
    for (const count of dayCounts.values()) {
      freq.set(count, (freq.get(count) || 0) + 1);
    }

    let typicalBlock = 1;
    let bestFreq = -1;
    for (const [cnt, f] of freq.entries()) {
      if (f > bestFreq || (f === bestFreq && cnt > typicalBlock)) {
        bestFreq = f;
        typicalBlock = cnt;
      }
    }

    return { totalHours, uniqueDays, avgHoursPerDay, typicalBlock };
  }

  function computeAttendanceInsights(subjects, reportsBySubjectId, byDate) {
    let totalAttended = 0;
    let totalConducted = 0;
    const subjectStats = [];

    for (const s of subjects || []) {
      const sid = String(s.SubjectId);
      const rows = reportsBySubjectId[sid] || [];
      const cadence = computeSubjectCadence(rows);
      let att = s.AttendedClasses != null ? Number(s.AttendedClasses) : null;
      let tot = s.TotalClasses != null ? Number(s.TotalClasses) : null;
      if ((att == null || tot == null) && rows.length) {
        att = rows.filter((r) => Number(r.Status) === 1).length;
        tot = rows.length;
      }
      if (att == null || tot == null || !(tot > 0)) continue;

      totalAttended += att;
      totalConducted += tot;
      const pct = (att / tot) * 100;
      const skipHours = pct >= 75 - 1e-7 ? Math.max(0, Math.floor(att / 0.75 - tot + 1e-9)) : 0;
      const attendHours = pct < 75 - 1e-7 ? Math.max(0, Math.ceil((0.75 * tot - att) / 0.25 - 1e-9)) : 0;
      subjectStats.push({
        subject: s,
        sid,
        code: s.SubjectCode || "",
        name: s.SubjectName || "",
        attended: att,
        total: tot,
        pct,
        skipHours,
        attendHours,
        cadence,
      });
    }

    const overallPct = totalConducted > 0 ? (totalAttended / totalConducted) * 100 : 0;
    const overallSkipHours =
      totalConducted > 0 && overallPct >= 75 - 1e-7
        ? Math.max(0, Math.floor(totalAttended / 0.75 - totalConducted + 1e-9))
        : 0;
    const overallAttendHours =
      totalConducted > 0 && overallPct < 75 - 1e-7
        ? Math.max(0, Math.ceil((0.75 * totalConducted - totalAttended) / 0.25 - 1e-9))
        : 0;

    subjectStats.sort((a, b) => a.pct - b.pct);
    const tightest = subjectStats[0] || null;

    // Average hours and distinct subjects scheduled per college day (~3 subjects/day)
    let totalAllSlots = 0;
    let totalDistinctSubjectsAcrossDays = 0;
    for (const arr of byDate.values()) {
      totalAllSlots += arr.length;
      const seenSubj = new Set();
      for (const e of arr) seenSubj.add(String(e._subjectId));
      totalDistinctSubjectsAcrossDays += seenSubj.size;
    }
    const avgCollegeHoursPerDay = byDate.size > 0 ? totalAllSlots / byDate.size : 0;
    const avgSubjectsPerDay = byDate.size > 0 ? totalDistinctSubjectsAcrossDays / byDate.size : 0;

    return {
      subjectStats,
      totalAttended,
      totalConducted,
      overallPct,
      overallSkipHours,
      overallAttendHours,
      avgCollegeHoursPerDay,
      avgSubjectsPerDay,
      tightest,
    };
  }

  function simulateSkipPlan(insights, simDays) {
    const days = Math.max(1, Number(simDays) || 1);
    const estHoursPerDay =
      insights.avgCollegeHoursPerDay > 0
        ? Math.max(1, Math.round(insights.avgCollegeHoursPerDay))
        : Math.min(insights.subjectStats.length || 3, 3) * 2;
    const totalDayMissedHours = estHoursPerDay * days;
    const newOverallTotal = insights.totalConducted + totalDayMissedHours;
    const overallAfterPct = newOverallTotal > 0 ? (insights.totalAttended / newOverallTotal) * 100 : insights.overallPct;

    const items = [];
    let anyBelow75 = false;
    let anyBelow80 = false;

    for (const st of insights.subjectStats) {
      const perScheduledDay =
        st.cadence.typicalBlock > 0
          ? st.cadence.typicalBlock
          : st.cadence.avgHoursPerDay > 0
          ? Math.max(1, Math.round(st.cadence.avgHoursPerDay))
          : 2;
      const missedHours = perScheduledDay * days;

      const newTotal = st.total + missedHours;
      const afterPct = newTotal > 0 ? (st.attended / newTotal) * 100 : st.pct;
      if (afterPct < 75 - 1e-7) anyBelow75 = true;
      else if (afterPct < 80) anyBelow80 = true;

      items.push({
        code: st.code || st.name,
        name: st.name,
        perScheduledDay,
        missedHours,
        beforePct: st.pct,
        afterPct,
        dropsBelow75: afterPct < 75 - 1e-7,
        dropsBelow80: afterPct >= 75 - 1e-7 && afterPct < 80,
      });
    }

    return {
      days,
      estHoursPerDay,
      totalDayMissedHours,
      overallAfterPct,
      items,
      anyBelow75,
      anyBelow80,
    };
  }

  function renderInsightsSection(insights) {
    const wrap = el("div", "pesu-ins-wrap");
    if (!insights.subjectStats.length) return wrap;

    const grid = el("div", "pesu-ins-grid");

    // Card 1: Overall aggregate
    const c1 = el("div", "pesu-ins-card");
    c1.appendChild(el("div", "pesu-ins-label", "Overall"));
    c1.appendChild(
      el("div", "pesu-ins-val", `${insights.overallPct.toFixed(1)}% · ${insights.totalAttended}/${insights.totalConducted}h`)
    );
    const fullDaysText =
      insights.avgCollegeHoursPerDay > 1.05 && insights.overallSkipHours > 0
        ? ` (~${(Math.floor((insights.overallSkipHours / insights.avgCollegeHoursPerDay) * 2) / 2)} days)`
        : "";
    c1.appendChild(
      el(
        "div",
        "pesu-ins-sub",
        insights.overallSkipHours > 0
          ? `Skip ${insights.overallSkipHours}h${fullDaysText} · ${insights.avgCollegeHoursPerDay.toFixed(1)}h/day`
          : insights.overallAttendHours > 0
          ? `Attend ${insights.overallAttendHours}h for 75%`
          : "At 75% line"
      )
    );
    grid.appendChild(c1);

    // Card 2: Tightest subject
    if (insights.tightest) {
      const t = insights.tightest;
      const c2 = el("div", "pesu-ins-card");
      c2.appendChild(el("div", "pesu-ins-label", t.pct < 75 ? "Below 75%" : "Lowest Subject"));
      c2.appendChild(el("div", "pesu-ins-val", `${t.code || t.name} · ${t.pct.toFixed(1)}%`));
      const pace = t.cadence.avgHoursPerDay > 1.05 ? ` (~${t.cadence.avgHoursPerDay.toFixed(1)}h/day)` : "";
      c2.appendChild(
        el(
          "div",
          "pesu-ins-sub",
          t.pct < 75
            ? `Attend ${t.attendHours}h${pace} for 75%`
            : `Skip ${t.skipHours}h${pace}`
        )
      );
      grid.appendChild(c2);
    }

    wrap.appendChild(grid);

    // Interactive Skip Calculator (days only - rotating ~3 subjects/day schedule)
    const simBox = el("div", "pesu-sim-box");
    const simHead = el("div", "pesu-da-drawer-head");
    simHead.style.marginBottom = "4px";
    simHead.appendChild(el("div", "pesu-da-title", "Skip Days"));

    const controls = el("div", "pesu-da-chips");
    for (const d of [1, 2, 3]) {
      const active = state.simDays === d;
      const b = el("button", `pesu-da-btn${active ? " pesu-da-btn-active" : ""}`, `${d} day${d > 1 ? "s" : ""}`);
      b.type = "button";
      b.addEventListener("click", () => {
        state.simDays = d;
        renderAll();
      });
      controls.appendChild(b);
    }
    simHead.appendChild(controls);
    simBox.appendChild(simHead);

    const sim = simulateSkipPlan(insights, state.simDays);
    const simNote =
      `Miss ${sim.days} day${sim.days > 1 ? "s" : ""}: ${sim.totalDayMissedHours}h, overall ${insights.overallPct.toFixed(1)}% → ${sim.overallAfterPct.toFixed(1)}%. ` +
      `Timetable changes weekly, so per subject${sim.days > 1 ? ` (if class all ${sim.days} days)` : ""}:`;
    simBox.appendChild(el("div", "pesu-da-meta", simNote));

    const pills = el("div", "pesu-sim-pills");
    for (const it of sim.items) {
      const cls = it.dropsBelow75
        ? "pesu-sim-pill pesu-sim-pill-danger"
        : it.dropsBelow80
        ? "pesu-sim-pill pesu-sim-pill-warn"
        : "pesu-sim-pill";
      const tag = it.dropsBelow75 ? " (Below 75%)" : "";
      pills.appendChild(
        el(
          "span",
          cls,
          `${it.code}: ${it.beforePct.toFixed(1)}% → ${it.afterPct.toFixed(1)}%${tag}`
        )
      );
    }
    simBox.appendChild(pills);
    wrap.appendChild(simBox);

    return wrap;
  }

  /* ───────────── subject row & calendar rendering ───────────── */

  function buildDayList(entries, { filter = "all" } = {}) {
    const filtered = entries.filter((entry) => {
      if (filter === "absent") return Number(entry.Status) === 2;
      if (filter === "present") return Number(entry.Status) === 1;
      return true;
    });

    if (!filtered.length) {
      return el("div", "pesu-da-note", "No matching class records for this filter.");
    }

    const byDate = new Map();
    for (const item of filtered) {
      const { key, label } = formatIstDate(item.DateOfAttendance);
      if (!byDate.has(key)) byDate.set(key, { key, label, items: [] });
      byDate.get(key).items.push(item);
    }

    const daysSorted = Array.from(byDate.values()).sort((a, b) => b.key.localeCompare(a.key));
    const listWrap = el("div", "pesu-da-days");

    for (const day of daysSorted) {
      day.items.sort((a, b) => String(a.StartTime || "").localeCompare(String(b.StartTime || "")));
      const row = el("div", "pesu-da-day-row");
      row.appendChild(el("div", "pesu-da-day-date", day.label));

      const slotsWrap = el("div", "pesu-da-slots");
      for (const item of day.items) {
        const info = statusInfo(item.Status);
        const cls =
          info.kind === "present"
            ? "pesu-da-slot pesu-da-slot-present"
            : info.kind === "absent"
            ? "pesu-da-slot pesu-da-slot-absent"
            : "pesu-da-slot";
        const badge = el("span", cls, `${formatSlotRange(item.StartTime, item.EndTime)} · ${info.label}`);
        if (item.Description) badge.title = String(item.Description);
        slotsWrap.appendChild(badge);
      }

      row.appendChild(slotsWrap);
      listWrap.appendChild(row);
    }
    return listWrap;
  }

  function renderDetailDrawer(subject) {
    const sid = String(subject.SubjectId);
    const rows = state.reportsBySubjectId[sid];
    const filter = state.subjectFilter[sid] || "all";
    const drawer = el("div", "pesu-da-drawer");

    const head = el("div", "pesu-da-drawer-head");
    head.appendChild(el("div", "pesu-da-title", `${subject.SubjectCode || ""} - ${subject.SubjectName || ""}`));

    if (!rows) {
      drawer.appendChild(head);
      drawer.appendChild(el("div", "pesu-da-note", state.loading ? "Loading class dates..." : "No class records loaded yet."));
      return drawer;
    }

    let present = 0;
    let absent = 0;
    for (const r of rows) {
      if (Number(r.Status) === 1) present++;
      else if (Number(r.Status) === 2) absent++;
    }

    const chips = el("div", "pesu-da-chips");
    const makeFilterBtn = (key, label) => {
      const btn = el("button", `pesu-da-btn${filter === key ? " pesu-da-btn-active" : ""}`, label);
      btn.type = "button";
      btn.addEventListener("click", () => {
        state.subjectFilter[sid] = key;
        renderAll();
      });
      return btn;
    };

    chips.appendChild(el("span", "pesu-da-chip pesu-da-chip-p", `${present} Present`));
    chips.appendChild(el("span", "pesu-da-chip pesu-da-chip-a", `${absent} Absent`));
    chips.appendChild(makeFilterBtn("all", `All (${rows.length})`));
    chips.appendChild(makeFilterBtn("absent", `Absences (${absent})`));
    chips.appendChild(makeFilterBtn("present", `Present (${present})`));
    head.appendChild(chips);
    drawer.appendChild(head);
    drawer.appendChild(buildDayList(rows, { filter }));
    return drawer;
  }

  function renderCalendarBelowTable(mountParent, afterNode) {
    let wrap = document.getElementById(CAL_WRAP_ID);
    if (!wrap) {
      wrap = el("div");
      wrap.id = CAL_WRAP_ID;
      mountParent.insertBefore(wrap, afterNode ? afterNode.nextSibling : null);
    }
    wrap.replaceChildren();

    if (!state.connected) {
      const top = el("div", "pesu-da-top");
      const left = el("div", "pesu-da-title-wrap");
      left.appendChild(el("span", "pesu-da-title", "Day-by-Day Calendar"));
      const metaText = state.credentialsInvalid
        ? "Saved password was rejected - it may have changed. Enter the new one once."
        : state.credentialsSaved
        ? state.loginError || "Could not sign in automatically."
        : "Sign in once. The password stays on this device and is reused automatically.";
      left.appendChild(el("span", "pesu-da-meta", metaText));

      const actions = el("div", "pesu-da-chips");
      if (state.credentialsSaved && !state.credentialsInvalid) {
        const retryBtn = el("button", "pesu-da-btn", "Retry sign-in");
        retryBtn.type = "button";
        retryBtn.title = "Try the saved password again";
        retryBtn.disabled = state.loading;
        retryBtn.addEventListener("click", async () => {
          const ok = await autoLoginNow(true);
          if (ok) await syncAllReports(true);
        });
        actions.appendChild(retryBtn);
      }
      const btn = el(
        "button",
        "pesu-da-btn pesu-da-btn-primary",
        state.authOpen
          ? "Close"
          : state.credentialsInvalid
          ? "Update password"
          : "Unlock now"
      );
      btn.type = "button";
      btn.addEventListener("click", () => {
        state.authOpen = !state.authOpen;
        state.error = "";
        renderAll();
      });
      actions.appendChild(btn);

      top.appendChild(left);
      top.appendChild(actions);
      wrap.appendChild(top);
      if (state.error) wrap.appendChild(el("div", "pesu-da-error", state.error));
      if (state.authOpen) wrap.appendChild(renderAuthSection());
      return;
    }

    const byDate = buildRecordsByDateMap();
    ensureSelectedCalendarPosition(byDate);

    if (byDate.size > 0 && state.listData?.ATTENDANCE_LIST?.length) {
      const insights = computeAttendanceInsights(state.listData.ATTENDANCE_LIST, state.reportsBySubjectId, byDate);
      wrap.appendChild(renderInsightsSection(insights));
    }

    const layout = el("div", "pesu-cal-layout");

    // Left: Month calendar
    const calBox = el("div", "pesu-cal-box");
    const head = el("div", "pesu-cal-head");
    const nav = el("div", "pesu-cal-nav");

    const prevBtn = el("button", "pesu-da-btn", "<");
    prevBtn.type = "button";
    prevBtn.title = "Previous month";
    prevBtn.addEventListener("click", () => {
      if (state.calMonth === 0) {
        state.calMonth = 11;
        state.calYear--;
      } else {
        state.calMonth--;
      }
      renderAll();
    });

    const nextBtn = el("button", "pesu-da-btn", ">");
    nextBtn.type = "button";
    nextBtn.title = "Next month";
    nextBtn.addEventListener("click", () => {
      if (state.calMonth === 11) {
        state.calMonth = 0;
        state.calYear++;
      } else {
        state.calMonth++;
      }
      renderAll();
    });

    const monthTitle = el("div", "pesu-cal-month", `${FULL_MONTHS[state.calMonth]} ${state.calYear}`);
    nav.appendChild(prevBtn);
    nav.appendChild(monthTitle);
    nav.appendChild(nextBtn);
    head.appendChild(nav);

    // Month summary pills
    let mPresent = 0;
    let mAbsent = 0;
    const monthPrefix = `${state.calYear}-${String(state.calMonth + 1).padStart(2, "0")}-`;
    for (const [key, items] of byDate.entries()) {
      if (!key.startsWith(monthPrefix)) continue;
      for (const it of items) {
        if (Number(it.Status) === 1) mPresent++;
        else if (Number(it.Status) === 2) mAbsent++;
      }
    }
    const rightChips = el("div", "pesu-da-chips");
    rightChips.appendChild(el("span", "pesu-da-chip pesu-da-chip-p", `${mPresent}P`));
    rightChips.appendChild(el("span", "pesu-da-chip pesu-da-chip-a", `${mAbsent}A`));

    const keys = Array.from(byDate.keys()).sort();
    if (keys.length) {
      const latestBtn = el("button", "pesu-da-btn", "Latest");
      latestBtn.type = "button";
      latestBtn.title = "Jump to most recent class date";
      latestBtn.addEventListener("click", () => {
        const lastKey = keys[keys.length - 1];
        const m = lastKey.match(/^(\d{4})-(\d{2})-/);
        if (m) {
          state.calYear = parseInt(m[1], 10);
          state.calMonth = parseInt(m[2], 10) - 1;
        }
        state.selectedDateKey = lastKey;
        renderAll();
      });
      rightChips.appendChild(latestBtn);
    }
    if (state.expired) {
      const reauthBtn = el("button", "pesu-da-btn pesu-da-btn-primary", state.authOpen ? "Close" : "Re-sync");
      reauthBtn.type = "button";
      reauthBtn.title = "Session expired - sign in to refresh latest classes";
      reauthBtn.addEventListener("click", () => {
        state.authOpen = !state.authOpen;
        state.error = "";
        renderAll();
      });
      rightChips.appendChild(reauthBtn);
    }
    head.appendChild(rightChips);
    calBox.appendChild(head);

    const wdays = el("div", "pesu-cal-weekdays");
    for (const d of DAYS) wdays.appendChild(el("div", "pesu-cal-wday", d));
    calBox.appendChild(wdays);

    const grid = el("div", "pesu-cal-grid");
    const firstDow = new Date(Date.UTC(state.calYear, state.calMonth, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(state.calYear, state.calMonth + 1, 0)).getUTCDate();

    for (let i = 0; i < firstDow; i++) {
      grid.appendChild(el("div", "pesu-cal-cell-empty"));
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dKey = `${state.calYear}-${String(state.calMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const isToday = dKey === istTodayParts().key;
      const entries = byDate.get(dKey) || [];
      let p = 0;
      let a = 0;
      for (const it of entries) {
        if (Number(it.Status) === 1) p++;
        else if (Number(it.Status) === 2) a++;
      }

      let cellCls = "pesu-cal-cell";
      if (!entries.length) cellCls += " pesu-cal-cell-muted";
      else if (a === 0 && p > 0) cellCls += " pesu-cal-cell-present";
      else if (p === 0 && a > 0) cellCls += " pesu-cal-cell-absent";
      else cellCls += " pesu-cal-cell-mixed";

      if (isToday) cellCls += " pesu-cal-cell-today";
      if (state.selectedDateKey === dKey) cellCls += " pesu-cal-cell-selected";

      const cell = el("button", cellCls);
      cell.type = "button";
      if (isToday) cell.title = "Today";
      cell.appendChild(el("span", "pesu-cal-dnum", String(d)));

      if (entries.length) {
        let dotText = "";
        let dotCls = "pesu-cal-dots ";
        if (a === 0) {
          dotText = `${p}P`;
          dotCls += "pesu-cal-dots-p";
        } else if (p === 0) {
          dotText = `${a}A`;
          dotCls += "pesu-cal-dots-a";
        } else {
          dotText = `${p}P·${a}A`;
          dotCls += "pesu-cal-dots-m";
        }
        cell.appendChild(el("span", dotCls, dotText));
      }
      if (isToday) cell.appendChild(el("span", "pesu-cal-today-tag", "Today"));

      cell.addEventListener("click", () => {
        state.userPickedDate = true;
        state.selectedDateKey = dKey;
        renderAll();
      });
      grid.appendChild(cell);
    }

    calBox.appendChild(grid);

    const legend = el("div", "pesu-cal-legend");
    const addLegend = (bg, border, label) => {
      const item = el("span");
      const sw = el("span", "pesu-cal-dot-swatch");
      sw.style.background = bg;
      sw.style.border = `1px solid ${border}`;
      item.appendChild(sw);
      item.appendChild(document.createTextNode(label));
      legend.appendChild(item);
    };
    addLegend("#dcfce7", "#22c55e", "All Present");
    addLegend("#fef3c7", "#eab308", "Mixed");
    addLegend("#fee2e2", "#ef4444", "Absent");
    calBox.appendChild(legend);

    // Right: Selected Day breakdown (across all subjects, sorted by slot time)
    const dayBox = el("div", "pesu-cal-daybox");
    const selectedEntries = byDate.get(state.selectedDateKey) || [];
    let dPresent = 0;
    let dAbsent = 0;
    for (const e of selectedEntries) {
      if (Number(e.Status) === 1) dPresent++;
      else if (Number(e.Status) === 2) dAbsent++;
    }

    const selectedIsToday = state.selectedDateKey === istTodayParts().key;
    const dayHead = el("div", "pesu-da-drawer-head");
    dayHead.appendChild(
      el("div", "pesu-da-title", (selectedIsToday ? "Today - " : "") + labelFromDateKey(state.selectedDateKey))
    );

    const dayChips = el("div", "pesu-da-chips");
    const mkDayFilter = (key, label) => {
      const b = el("button", `pesu-da-btn${state.dayFilter === key ? " pesu-da-btn-active" : ""}`, label);
      b.type = "button";
      b.addEventListener("click", () => {
        state.dayFilter = key;
        renderAll();
      });
      return b;
    };
    dayChips.appendChild(mkDayFilter("all", `All (${selectedEntries.length})`));
    dayChips.appendChild(mkDayFilter("absent", `Absent (${dAbsent})`));
    dayChips.appendChild(mkDayFilter("present", `Present (${dPresent})`));
    dayHead.appendChild(dayChips);
    dayBox.appendChild(dayHead);

    const filteredEntries = selectedEntries.filter((entry) => {
      if (state.dayFilter === "absent") return Number(entry.Status) === 2;
      if (state.dayFilter === "present") return Number(entry.Status) === 1;
      return true;
    });

    if (state.loading && !byDate.size) {
      dayBox.appendChild(el("div", "pesu-da-note", "Syncing day-to-day attendance..."));
    } else if (!filteredEntries.length) {
      dayBox.appendChild(
        el(
          "div",
          "pesu-da-note",
          selectedEntries.length
            ? "No classes match the selected filter on this date."
            : "No classes recorded on this date."
        )
      );
    } else {
      const list = el("div", "pesu-day-list");
      for (const entry of filteredEntries) {
        const row = el("div", "pesu-day-item");
        const main = el("div", "pesu-day-item-main");
        main.appendChild(el("div", "pesu-day-time", formatSlotRange(entry.StartTime, entry.EndTime)));
        const subjTitle = [entry._courseCode, entry._courseName].filter(Boolean).join(" - ") || "Class";
        main.appendChild(el("div", "pesu-day-subj", subjTitle));
        if (entry.Description) {
          main.appendChild(el("div", "pesu-day-desc", entry.Description));
        }

        const st = statusInfo(entry.Status);
        const pillCls =
          st.kind === "present"
            ? "pesu-day-status pesu-day-status-p"
            : st.kind === "absent"
            ? "pesu-day-status pesu-day-status-a"
            : "pesu-day-status";
        row.appendChild(main);
        row.appendChild(el("span", pillCls, st.label));
        list.appendChild(row);
      }
      dayBox.appendChild(list);
    }

    layout.appendChild(calBox);
    layout.appendChild(dayBox);
    wrap.appendChild(layout);

    if (state.error) {
      wrap.appendChild(el("div", "pesu-da-error", state.error));
    }
    if (state.authOpen) {
      wrap.appendChild(renderAuthSection());
    }
  }

  /* ───────────── actions ───────────── */

  // Use the saved password to sign in without any form. Returns true when a
  // working session was restored.
  async function autoLoginNow(showFeedback) {
    if (state.retryingAuth) return false;
    state.retryingAuth = true;
    if (showFeedback) {
      state.loading = true;
      state.error = "";
      renderAll();
    }

    const res = await sendMsg({ action: "PESU_ATT_AUTO_LOGIN" });
    state.retryingAuth = false;
    if (showFeedback) state.loading = false;

    if (res.ok) {
      state.connected = true;
      state.expired = false;
      state.user = res.user || state.user;
      state.credentialsSaved = true;
      state.credentialsInvalid = false;
      state.loginError = "";
      state.autoPrompted = false;
      state.authOpen = false;
      renderAll();
      return true;
    }

    state.credentialsSaved = !!res.credentialsSaved;
    state.credentialsInvalid = !!res.credentialsInvalid;
    state.loginError = res.error || state.loginError;
    if (showFeedback) {
      state.error = res.error || "Automatic sign-in failed.";
      renderAll();
    }
    return false;
  }

  async function syncAllReports(forceRefresh = false) {
    state.loading = true;
    state.error = "";
    renderAll();

    const res = await sendMsg({
      action: "PESU_ATT_FETCH_ALL_REPORTS",
      batchClassId: state.batchClassId,
      semIndexVal: state.semIndexVal,
      forceRefresh,
    });
    state.loading = false;

    if (res.ok) {
      state.expired = false;
      state.listData = res.listData || state.listData;
      state.reportsBySubjectId = res.subjects || state.reportsBySubjectId;
      state.fetchedAt = res.fetchedAt || Date.now();
    } else {
      if (res.code === "SESSION_EXPIRED" || res.code === "NOT_CONNECTED") {
        if (res.code === "NOT_CONNECTED") state.connected = false;
        state.error = res.error || "Could not fetch day-to-day attendance.";

        // The session died mid-sync: sign in again with the saved password and
        // retry once, so the user never has to press anything.
        const recovered = await autoLoginNow(false);
        if (recovered) {
          const retry = await sendMsg({
            action: "PESU_ATT_FETCH_ALL_REPORTS",
            batchClassId: state.batchClassId,
            semIndexVal: state.semIndexVal,
            forceRefresh: true,
          });
          if (retry.ok) {
            state.expired = false;
            state.error = "";
            state.listData = retry.listData || state.listData;
            state.reportsBySubjectId = retry.subjects || state.reportsBySubjectId;
            state.fetchedAt = retry.fetchedAt || Date.now();
            renderAll();
            return;
          }
          state.error = retry.error || state.error;
          if (retry.code === "SESSION_EXPIRED") state.expired = true;
        } else if (state.credentialsInvalid) {
          state.expired = false;
          state.authOpen = true;
        }
      } else {
        state.error = res.error || "Could not fetch day-to-day attendance.";
      }
      if (res.cached) {
        state.listData = res.cached.listData || state.listData;
        state.reportsBySubjectId = res.cached.subjects || state.reportsBySubjectId;
        state.fetchedAt = res.cached.fetchedAt || state.fetchedAt;
      }
    }
    renderAll();
  }

  async function toggleSubjectRow(subject) {
    const sid = String(subject.SubjectId);
    if (state.expandedSubjectId === sid) {
      state.expandedSubjectId = null;
      renderAll();
      return;
    }

    state.expandedSubjectId = sid;
    renderAll();

    if (state.reportsBySubjectId[sid]) return;

    const meta = studentMetaForSubject(sid);
    state.loading = true;
    state.error = "";
    renderAll();

    const res = await sendMsg({
      action: "PESU_ATT_FETCH_SUBJECT_REPORT",
      subjectId: sid,
      batchClassId: meta?.BatchClassId || state.batchClassId || state.user?.batchClass,
      classBatchSectionId: meta?.ClassBatchSectionId || state.user?.classBatchSection,
      idType: subject.IdType ?? 1,
      subjectInfo: `${subject.SubjectCode || ""} - ${subject.SubjectName || ""}`,
    });
    state.loading = false;

    if (res.ok && Array.isArray(res.rows)) {
      state.expired = false;
      state.reportsBySubjectId[sid] = res.rows;
      state.fetchedAt = res.fetchedAt || Date.now();
    } else {
      if (res.code === "SESSION_EXPIRED") state.expired = true;
      if (Array.isArray(res.rows)) state.reportsBySubjectId[sid] = res.rows;
      state.error = res.error || "Could not load subject log.";
    }
    renderAll();
  }

  /* ───────────── auth fallback panel & top bar ───────────── */

  function renderAuthSection() {
    const wrap = el("div", "pesu-da-auth");
    const tabs = el("div", "pesu-da-tabs");

    const mkTab = (tabKey, label) => {
      const b = el("button", `pesu-da-btn${state.authTab === tabKey ? " pesu-da-btn-active" : ""}`, label);
      b.type = "button";
      b.addEventListener("click", () => {
        state.authTab = tabKey;
        state.error = "";
        renderAll();
      });
      return b;
    };
    tabs.appendChild(mkTab("password", "SRN & Password"));
    tabs.appendChild(mkTab("otp", "OTP Login"));
    wrap.appendChild(tabs);

    if (state.authTab === "password") {
      const form = el("form", "pesu-da-form");
      const fUser = el("div", "pesu-da-field");
      const lUser = el("label", "", "SRN / Username");
      lUser.htmlFor = "pesu-da-srn";
      const iUser = el("input");
      iUser.id = "pesu-da-srn";
      iUser.name = "username";
      iUser.type = "text";
      iUser.autocomplete = "username";
      iUser.placeholder = "e.g. PES1UG24CS001";
      if (state.user?.loginId) iUser.value = state.user.loginId;
      else if (state.savedUsername) iUser.value = state.savedUsername;
      fUser.appendChild(lUser);
      fUser.appendChild(iUser);

      const fPass = el("div", "pesu-da-field");
      const lPass = el("label", "", "Password");
      lPass.htmlFor = "pesu-da-pass";
      const iPass = el("input");
      iPass.id = "pesu-da-pass";
      iPass.name = "password";
      iPass.type = "password";
      iPass.autocomplete = "current-password";
      iPass.placeholder = "PESU password";
      fPass.appendChild(lPass);
      fPass.appendChild(iPass);

      const submitBtn = el("button", "pesu-da-btn pesu-da-btn-primary", state.loading ? "Signing in..." : "Sign in & Sync");
      submitBtn.type = "submit";
      submitBtn.disabled = state.loading;

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!iUser.value.trim() || !iPass.value) {
          state.error = "Enter both SRN/Username and password.";
          renderAll();
          return;
        }
        state.loading = true;
        state.error = "";
        renderAll();

        const res = await sendMsg({
          action: "PESU_ATT_LOGIN_PASSWORD",
          username: iUser.value,
          password: iPass.value,
          remember: true,
        });
        state.loading = false;
        if (!res.ok) {
          state.error = res.error || "Sign in failed.";
          if (res.invalidCredentials) {
            // Wrong/old password: say it plainly so the user knows to type the
            // current one, and keep the form open.
            state.credentialsInvalid = true;
            state.credentialsSaved = false;
          }
          renderAll();
          return;
        }
        state.connected = true;
        state.expired = false;
        state.user = res.user;
        state.credentialsSaved = true;
        state.credentialsInvalid = false;
        state.loginError = "";
        state.savedUsername = String(iUser.value || "").trim();
        state.authOpen = false;
        state.autoPrompted = false;
        await syncAllReports(true);
      });

      form.appendChild(fUser);
      form.appendChild(fPass);
      form.appendChild(submitBtn);
      wrap.appendChild(form);
      wrap.appendChild(
        el(
          "div",
          "pesu-da-note",
          "Your password is encrypted and kept only in this browser. The extension reuses it to sign in again whenever the 30-minute session expires - no login prompt."
        )
      );
    } else {
      const form = el("form", "pesu-da-form");
      const fVal = el("div", "pesu-da-field");
      const lVal = el("label", "", "Registered Mobile or Email");
      lVal.htmlFor = "pesu-da-otp-val";
      const iVal = el("input");
      iVal.id = "pesu-da-otp-val";
      iVal.type = "text";
      iVal.placeholder = "10-digit mobile or email";
      iVal.autocomplete = "username";
      if (state.otpValue) iVal.value = state.otpValue;
      else if (state.user?.phone) iVal.value = state.user.phone;
      iVal.addEventListener("input", () => {
        state.otpValue = iVal.value;
      });
      fVal.appendChild(lVal);
      fVal.appendChild(iVal);

      const sendOtpBtn = el("button", "pesu-da-btn", state.loading ? "Sending..." : "Send OTP");
      sendOtpBtn.type = "button";
      sendOtpBtn.disabled = state.loading;
      sendOtpBtn.addEventListener("click", async () => {
        const value = iVal.value.trim();
        state.otpValue = value;
        if (!value) {
          state.error = "Please enter your mobile number or email.";
          renderAll();
          return;
        }
        state.loading = true;
        state.error = "";
        state.otpStatus = "";
        renderAll();
        const res = await sendMsg({ action: "PESU_ATT_OTP_SEND", value });
        state.loading = false;
        if (!res.ok) {
          state.error = res.error || "Failed to send OTP.";
        } else {
          state.otpSent = true;
          state.otpCode = "";
          state.otpLoginType = res.loginType || (/^\S+@\S+$/.test(value) ? "2" : "1");
          state.otpStatus = res.message || "OTP sent. Enter the 4-character code.";
        }
        renderAll();
      });

      form.appendChild(fVal);
      form.appendChild(sendOtpBtn);

      if (state.otpSent) {
        const fOtp = el("div", "pesu-da-field");
        const lOtp = el("label", "", "4-Character OTP");
        lOtp.htmlFor = "pesu-da-otp-code";
        const iOtp = el("input");
        iOtp.id = "pesu-da-otp-code";
        iOtp.type = "text";
        iOtp.autocomplete = "one-time-code";
        iOtp.placeholder = "4-character code";
        iOtp.maxLength = 4;
        if (state.otpCode) iOtp.value = state.otpCode;
        iOtp.addEventListener("input", () => {
          state.otpCode = iOtp.value;
        });
        fOtp.appendChild(lOtp);
        fOtp.appendChild(iOtp);

        const verifyBtn = el("button", "pesu-da-btn pesu-da-btn-primary", state.loading ? "Verifying..." : "Verify & Sync");
        verifyBtn.type = "submit";
        verifyBtn.disabled = state.loading;

        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          const value = iVal.value.trim();
          const otp = iOtp.value.trim().toUpperCase();
          state.otpValue = value;
          state.otpCode = otp;
          if (!value || !/^[A-Z0-9]{4}$/.test(otp)) {
            state.error = "Enter your mobile/email and the 4-character OTP.";
            renderAll();
            return;
          }
          state.loading = true;
          state.error = "";
          renderAll();
          const res = await sendMsg({
            action: "PESU_ATT_OTP_VERIFY",
            value,
            otp,
            loginType: state.otpLoginType,
          });
          state.loading = false;
          if (!res.ok) {
            state.error = res.error || "OTP verification failed.";
            renderAll();
            return;
          }
          state.connected = true;
          state.expired = false;
          state.otpSent = false;
          state.otpStatus = "";
          state.otpValue = "";
          state.otpCode = "";
          state.otpLoginType = "";
          state.user = res.user;
          state.authOpen = false;
          await syncAllReports(true);
        });

        form.appendChild(fOtp);
        form.appendChild(verifyBtn);
      }

      wrap.appendChild(form);
      if (state.otpStatus) {
        wrap.appendChild(el("div", "pesu-da-note", state.otpStatus));
      }
    }

    return wrap;
  }

  /* ───────────── table integration ───────────── */

  function clearTableEnhancements(table) {
    table.querySelectorAll(`[${DAILY_COL_ATTR}]`).forEach((n) => n.remove());
    table.querySelectorAll(`tr[${DAILY_DETAIL_ATTR}]`).forEach((n) => n.remove());
  }

  function enhanceTable(table) {
    const headerRow = (table.tHead && table.tHead.rows[0]) || table.rows[0];
    if (!headerRow) return;

    if (!state.connected) {
      clearTableEnhancements(table);
      return;
    }

    const { codeIdx, nameIdx } = headerIndices(headerRow);
    if (codeIdx < 0 && nameIdx < 0) return;

    let dailyHeader = Array.from(headerRow.cells).find((c) => c.hasAttribute(DAILY_COL_ATTR));
    if (!dailyHeader) {
      dailyHeader = document.createElement("th");
      dailyHeader.setAttribute(DAILY_COL_ATTR, "1");
      dailyHeader.textContent = "Class Dates";
      dailyHeader.style.whiteSpace = "nowrap";
      headerRow.appendChild(dailyHeader);
    }

    table.querySelectorAll(`tr[${DAILY_DETAIL_ATTR}]`).forEach((n) => n.remove());

    const tbody = table.tBodies[0] || table;
    const bodyRows = Array.from(tbody.rows).filter((r) => r !== headerRow && !r.hasAttribute(DAILY_DETAIL_ATTR));
    let planHintsUpdated = false;

    for (const row of bodyRows) {
      if (row.cells.length < 2) continue;
      const codeText = codeIdx >= 0 && row.cells[codeIdx] ? row.cells[codeIdx].textContent : "";
      const nameText = nameIdx >= 0 && row.cells[nameIdx] ? row.cells[nameIdx].textContent : "";
      const subject = findSubjectMatch(codeText, nameText);

      let cell = Array.from(row.cells).find((c) => c.hasAttribute(DAILY_COL_ATTR));
      if (!cell) {
        cell = document.createElement("td");
        cell.setAttribute(DAILY_COL_ATTR, "1");
        cell.style.whiteSpace = "nowrap";
        row.appendChild(cell);
      }
      cell.replaceChildren();

      if (!subject) {
        cell.appendChild(el("span", "pesu-da-meta", state.loading ? "Syncing..." : "-"));
        continue;
      }

      const sid = String(subject.SubjectId);
      const isExpanded = state.expandedSubjectId === sid;
      const cachedRows = state.reportsBySubjectId[sid];

      // Feed real per-subject hrs/day cadence into attendance.js's 75% plan column
      const planCell = Array.from(row.cells).find((c) => c.hasAttribute("data-pesu-plan"));
      if (planCell && Array.isArray(cachedRows) && cachedRows.length) {
        const cadence = computeSubjectCadence(cachedRows);
        const hpd = cadence.avgHoursPerDay > 0 ? cadence.avgHoursPerDay.toFixed(2) : "";
        const tb = String(cadence.typicalBlock || 1);
        if (planCell.dataset.pesuHoursPerDay !== hpd || planCell.dataset.pesuTypicalBlock !== tb) {
          planCell.dataset.pesuHoursPerDay = hpd;
          planCell.dataset.pesuTypicalBlock = tb;
          planHintsUpdated = true;
        }
      }

      let btnLabel = isExpanded ? "Hide dates" : "Show dates";
      if (Array.isArray(cachedRows)) {
        const abs = cachedRows.filter((r) => Number(r.Status) === 2).length;
        btnLabel = isExpanded ? "Hide dates" : `Dates (${abs} missed)`;
      }

      const btn = el("button", `pesu-da-btn${isExpanded ? " pesu-da-btn-active" : ""}`, btnLabel);
      btn.type = "button";
      btn.title = isExpanded ? "Hide date-wise attendance history" : "See all dates and hours attended/missed";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleSubjectRow(subject);
      });
      cell.appendChild(btn);

      if (isExpanded) {
        const detailTr = document.createElement("tr");
        detailTr.setAttribute(DAILY_DETAIL_ATTR, sid);
        const detailTd = document.createElement("td");
        detailTd.colSpan = Math.max(headerRow.cells.length, 6);
        detailTd.style.padding = "0";
        detailTd.appendChild(renderDetailDrawer(subject));
        detailTr.appendChild(detailTd);
        row.insertAdjacentElement("afterend", detailTr);
      }
    }

    if (planHintsUpdated && typeof window.__pesuRescanAttendance === "function") {
      window.__pesuRescanAttendance();
    }
  }

  /* ───────────── observer & lifecycle ───────────── */

  let queued = 0;
  let lastSeenBc = "";
  let hadMount = false;
  let lastRenderedTable = null;
  let lastRenderedRows = 0;
  let observerActive = false;
  const syncedSemestersThisLoad = new Set();

  const mo = new MutationObserver((mutations) => {
    attachWebsiteLoginHook();
    const external = mutations.some((m) => {
      const target = m.target && m.target.nodeType === 1 ? m.target : m.target?.parentElement;
      if (!target) return true;
      if (target.closest && target.closest(`#${CAL_WRAP_ID}`)) return false;
      if (target.closest && target.closest(`tr[${DAILY_DETAIL_ATTR}]`)) return false;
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

  function renderAll() {
    try {
      runWithoutObserver(() => {
        ensureStyles();
        const ctx = findAttendanceContext();
        if (!ctx.container && !ctx.table) return;

        const mountParent = ctx.container ? ctx.container.parentElement : ctx.table.parentElement;
        const anchorNode = ctx.container || ctx.table;
        if (!mountParent) return;

        if (ctx.table) {
          enhanceTable(ctx.table);
        }
        renderCalendarBelowTable(mountParent, anchorNode);
        lastRenderedTable = ctx.table || null;
        lastRenderedRows = ctx.table ? ctx.table.rows.length : 0;
      });
    } catch (err) {
      // A non-attendance page must not get a broken helper or an error.
      console.warn("PESU attendance helper skipped:", err);
    }
  }

  let initInFlight = null;
  let initQueued = false;

  async function initForCurrentSemester() {
    if (initInFlight) {
      initQueued = true;
      return initInFlight;
    }
    initInFlight = (async () => {
      try {
        do {
          initQueued = false;
          await runInitForCurrentSemester();
        } while (initQueued);
      } finally {
        initInFlight = null;
      }
    })();
    return initInFlight;
  }

  async function runInitForCurrentSemester() {
    const ctx = findAttendanceContext();
    if (!ctx.container && !ctx.table) return;

    const nextBc = ctx.batchClassId || state.batchClassId;
    const changedSem = nextBc !== state.batchClassId;
    state.batchClassId = nextBc;
    state.semIndexVal = ctx.semIndexVal;

    if (changedSem) {
      state.listData = null;
      state.reportsBySubjectId = {};
      state.expandedSubjectId = null;
      state.calYear = null;
      state.calMonth = null;
      state.selectedDateKey = "";
      state.userPickedDate = false;
    }

    let res = await sendMsg({ action: "PESU_ATT_GET_STATE", batchClassId: state.batchClassId });
    if (!res.ok) {
      // Retry once after waking the MV3 service worker in case the initial port closed on navigation.
      await sendMsg({ action: "PESU_ATT_PING" });
      await new Promise((r) => setTimeout(r, 350));
      res = await sendMsg({ action: "PESU_ATT_GET_STATE", batchClassId: state.batchClassId });
    }

    if (res.ok) {
      state.connected = !!res.connected;
      state.expired = !!res.expired;
      state.user = res.user;
      state.credentialsSaved = !!res.credentialsSaved;
      state.credentialsInvalid = !!res.credentialsInvalid;
      state.loginError = res.loginError || "";
      state.savedUsername = res.savedUsername || "";
      state.error = "";
      if (res.cached) {
        state.listData = res.cached.listData || null;
        state.reportsBySubjectId = res.cached.subjects || {};
        state.fetchedAt = res.cached.fetchedAt || 0;
      }
    } else {
      // Never auto-open the "Sign in once" prompt on a background messaging error;
      // show the actual error instead of pretending no password was saved.
      state.error = res.error || "Could not reach extension background worker. Refresh the page and try again.";
      renderAll();
      return;
    }

    // Saved password failed (changed/reset) or none saved yet: open the form
    // once and explain, instead of making the user hunt for a button.
    if (!state.connected && !state.authOpen && !state.autoPrompted && (!state.credentialsSaved || state.credentialsInvalid)) {
      state.autoPrompted = true;
      state.authOpen = true;
    } else if (state.connected) {
      state.autoPrompted = false;
    }
    renderAll();

    // Auto-refresh live attendance whenever the student opens My Attendance while logged in
    const semKey = state.batchClassId || "__default__";
    if (state.connected && !state.expired && !state.loading && !syncedSemestersThisLoad.has(semKey)) {
      syncedSemestersThisLoad.add(semKey);
      await syncAllReports(true);
    }
  }

  function checkPage() {
    queued = 0;
    attachWebsiteLoginHook();
    const ctx = findAttendanceContext();
    const hasMount = !!(ctx.container || ctx.table);
    if (!hasMount) {
      hadMount = false;
      lastRenderedTable = null;
      lastRenderedRows = 0;
      return;
    }
    if (!hadMount || ctx.batchClassId !== lastSeenBc) {
      hadMount = true;
      lastSeenBc = ctx.batchClassId;
      initForCurrentSemester().catch((err) => {
        console.warn("PESU attendance helper skipped:", err);
      });
      return;
    }
    const calMissing = !document.getElementById(CAL_WRAP_ID);
    const tableChanged =
      ctx.table !== lastRenderedTable || (ctx.table && ctx.table.rows.length !== lastRenderedRows);
    const missingCol =
      state.connected &&
      ctx.table &&
      !ctx.table.querySelector(`[${DAILY_COL_ATTR}]`);
    if (calMissing || tableChanged || missingCol) {
      renderAll();
    }
  }

  function scheduleCheck() {
    if (queued) return;
    queued = setTimeout(checkPage, 250);
  }

  document.addEventListener("change", (e) => {
    if (e.target && e.target.id === "semesters") {
      scheduleCheck();
    }
  });

  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      if (changes.pesuMobileAuth || changes.pesuMobileCredVault || changes.pesuMobileLoginIssue) {
        const ctx = findAttendanceContext();
        if (ctx.container || ctx.table) {
          initForCurrentSemester();
        }
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        attachWebsiteLoginHook();
        scheduleCheck();
      },
      { once: true }
    );
  } else {
    attachWebsiteLoginHook();
    scheduleCheck();
  }

  startObserver();
})();
