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
    calYear: null,
    calMonth: null, // 0..11
    selectedDateKey: "", // YYYY-MM-DD (IST)
    userPickedDate: false,
    dayFilter: "all", // "all" | "absent" | "present"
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
      document.querySelector('input[name="j_username"]');
    const passEl =
      document.getElementById("j_password") ||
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

    // Background worker authenticates against /MAcademy and prefetches day-to-day attendance
    // while the page navigates to the student dashboard.
    sendMsg({ action: "PESU_ATT_LOGIN_AND_PREFETCH", username, password });
  }

  let loginHooked = false;
  function attachWebsiteLoginHook() {
    if (loginHooked) return;
    const passEl =
      document.getElementById("j_password") ||
      document.querySelector('input[name="j_password"]');
    if (!passEl) return;
    loginHooked = true;

    document.addEventListener(
      "click",
      (e) => {
        const btn =
          e.target && e.target.closest
            ? e.target.closest('[id*="j_spring_security_check"], button[type="submit"], input[type="submit"], button.btn-primary')
            : null;
        if (btn) maybeCaptureWebsiteLogin();
      },
      true
    );
    document.addEventListener(
      "submit",
      (e) => {
        if (e.target && e.target.querySelector && e.target.querySelector('input[name="j_password"], #j_password')) {
          maybeCaptureWebsiteLogin();
        }
      },
      true
    );
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Enter" && (e.target?.id === "j_password" || e.target?.name === "j_password" || e.target?.id === "j_scriptusername")) {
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
    if (!state.selectedDateKey || (!state.userPickedDate && keys.length && !byDate.has(state.selectedDateKey))) {
      state.selectedDateKey = keys.length ? keys[keys.length - 1] : today.key;
    }
    if (state.calYear === null || state.calMonth === null) {
      const refKey = keys.length ? keys[keys.length - 1] : today.key;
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
    head.appendChild(el("div", "pesu-da-title", `${subject.SubjectCode || ""} — ${subject.SubjectName || ""}`));

    if (!rows) {
      drawer.appendChild(head);
      drawer.appendChild(el("div", "pesu-da-note", state.loading ? "Loading class-by-class log..." : "No records loaded yet."));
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
      left.appendChild(
        el("span", "pesu-da-meta", "Syncs automatically on your next PESU Academy login")
      );
      const btn = el("button", "pesu-da-btn pesu-da-btn-primary", state.authOpen ? "Close" : "Unlock now");
      btn.type = "button";
      btn.addEventListener("click", () => {
        state.authOpen = !state.authOpen;
        state.error = "";
        renderAll();
      });
      top.appendChild(left);
      top.appendChild(btn);
      wrap.appendChild(top);
      if (state.error) wrap.appendChild(el("div", "pesu-da-error", state.error));
      if (state.authOpen) wrap.appendChild(renderAuthSection());
      return;
    }

    const byDate = buildRecordsByDateMap();
    ensureSelectedCalendarPosition(byDate);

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
      reauthBtn.title = "Session expired — sign in to refresh latest classes";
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

      if (state.selectedDateKey === dKey) cellCls += " pesu-cal-cell-selected";

      const cell = el("button", cellCls);
      cell.type = "button";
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

    const dayHead = el("div", "pesu-da-drawer-head");
    dayHead.appendChild(el("div", "pesu-da-title", labelFromDateKey(state.selectedDateKey)));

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
        const subjTitle = [entry._courseCode, entry._courseName].filter(Boolean).join(" — ") || "Class";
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
      if (res.code === "SESSION_EXPIRED") {
        state.expired = true;
      } else if (res.code === "NOT_CONNECTED") {
        state.connected = false;
      }
      if (res.cached) {
        state.listData = res.cached.listData || state.listData;
        state.reportsBySubjectId = res.cached.subjects || state.reportsBySubjectId;
        state.fetchedAt = res.cached.fetchedAt || state.fetchedAt;
      }
      state.error = res.error || "Could not fetch day-to-day attendance.";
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
    tabs.appendChild(mkTab("otp", "4-Digit OTP"));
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
        state.loading = true;
        state.error = "";
        renderAll();

        const res = await sendMsg({
          action: "PESU_ATT_LOGIN_PASSWORD",
          username: iUser.value,
          password: iPass.value,
        });
        state.loading = false;
        if (!res.ok) {
          state.error = res.error || "Sign in failed.";
          renderAll();
          return;
        }
        state.connected = true;
        state.expired = false;
        state.user = res.user;
        state.authOpen = false;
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
          "Tip: When you log into PESU Academy normally, this extension syncs automatically — you only need this form if you were already logged in before installing."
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
      if (state.user?.phone) iVal.value = state.user.phone;
      fVal.appendChild(lVal);
      fVal.appendChild(iVal);

      const sendOtpBtn = el("button", "pesu-da-btn", state.loading ? "Sending..." : "Send OTP");
      sendOtpBtn.type = "button";
      sendOtpBtn.disabled = state.loading;
      sendOtpBtn.addEventListener("click", async () => {
        state.loading = true;
        state.error = "";
        state.otpStatus = "";
        renderAll();
        const res = await sendMsg({ action: "PESU_ATT_OTP_SEND", value: iVal.value });
        state.loading = false;
        if (!res.ok) {
          state.error = res.error || "Failed to send OTP.";
        } else {
          state.otpSent = true;
          state.otpStatus = res.message || "OTP sent. Enter the 4-digit code.";
        }
        renderAll();
      });

      form.appendChild(fVal);
      form.appendChild(sendOtpBtn);

      if (state.otpSent) {
        const fOtp = el("div", "pesu-da-field");
        const lOtp = el("label", "", "4-Digit OTP");
        lOtp.htmlFor = "pesu-da-otp-code";
        const iOtp = el("input");
        iOtp.id = "pesu-da-otp-code";
        iOtp.type = "text";
        iOtp.placeholder = "4-digit code";
        iOtp.maxLength = 8;
        fOtp.appendChild(lOtp);
        fOtp.appendChild(iOtp);

        const verifyBtn = el("button", "pesu-da-btn pesu-da-btn-primary", state.loading ? "Verifying..." : "Verify & Sync");
        verifyBtn.type = "submit";
        verifyBtn.disabled = state.loading;

        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          state.loading = true;
          state.error = "";
          renderAll();
          const res = await sendMsg({
            action: "PESU_ATT_OTP_VERIFY",
            value: iVal.value,
            otp: iOtp.value,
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
      dailyHeader.textContent = "Daily log";
      dailyHeader.style.whiteSpace = "nowrap";
      headerRow.appendChild(dailyHeader);
    }

    table.querySelectorAll(`tr[${DAILY_DETAIL_ATTR}]`).forEach((n) => n.remove());

    const tbody = table.tBodies[0] || table;
    const bodyRows = Array.from(tbody.rows).filter((r) => r !== headerRow && !r.hasAttribute(DAILY_DETAIL_ATTR));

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
        cell.appendChild(el("span", "pesu-da-meta", state.loading ? "Syncing..." : "—"));
        continue;
      }

      const sid = String(subject.SubjectId);
      const isExpanded = state.expandedSubjectId === sid;
      const cachedRows = state.reportsBySubjectId[sid];
      let btnLabel = isExpanded ? "Hide log" : "View log";
      if (Array.isArray(cachedRows)) {
        const abs = cachedRows.filter((r) => Number(r.Status) === 2).length;
        btnLabel = isExpanded ? "Hide log" : `View log (${abs}A)`;
      }

      const btn = el("button", `pesu-da-btn${isExpanded ? " pesu-da-btn-active" : ""}`, btnLabel);
      btn.type = "button";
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
  }

  async function initForCurrentSemester() {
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

    const res = await sendMsg({ action: "PESU_ATT_GET_STATE", batchClassId: state.batchClassId });
    if (res.ok) {
      state.connected = !!res.connected;
      state.expired = !!res.expired;
      state.user = res.user;
      if (res.cached) {
        state.listData = res.cached.listData || null;
        state.reportsBySubjectId = res.cached.subjects || {};
        state.fetchedAt = res.cached.fetchedAt || 0;
      }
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
      initForCurrentSemester();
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
      if (changes.pesuMobileAuth || changes.pesuDailyAttCache) {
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
