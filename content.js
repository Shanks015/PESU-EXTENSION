const observer = new MutationObserver(() => {
  upgradePdfIframes();
  ensureDarkNavToggle();
});
const pollInterval = setInterval(() => {
  upgradePdfIframes();
  ensureDarkNavToggle();
}, 800);

/* ───────────── dark mode ───────────── */

// One preference shared by the popup, top navbar button, and this page (the PDF
// document keeps its original colours).
const DARK_KEY = "pesuDark";
const DARK_STYLE_ID = "pesu-dark-style";
const DARK_NAV_ID = "pesu-dark-nav-item";
const DARK_BTN_ID = "pesu-dark-toggle";
let currentDark = false;

function ensureDarkStyle() {
  if (document.getElementById(DARK_STYLE_ID)) return;

  const style = document.createElement("style");
  style.id = DARK_STYLE_ID;
  // Charcoal + slate-grey dark palette (no harsh pitch-black or inverted cyan/light-blue).
  style.textContent = `
    html.pesu-dark-mode {
      color-scheme: dark;
      background-color: #1b1d22 !important;
    }
    html.pesu-dark-mode body,
    html.pesu-dark-mode .content-wrapper,
    html.pesu-dark-mode .content-right,
    html.pesu-dark-mode .content-right-wrapper,
    html.pesu-dark-mode #StudentProfilePESUContent,
    html.pesu-dark-mode .lgn-wrapper,
    html.pesu-dark-mode .lgn-wrapper-half,
    html.pesu-dark-mode .tab-content,
    html.pesu-dark-mode .page_header,
    html.pesu-dark-mode .page_footer {
      background-color: #1b1d22 !important;
      color: #e5e7eb !important;
    }
    html.pesu-dark-mode #pge_menu,
    html.pesu-dark-mode .navbar-default,
    html.pesu-dark-mode .navbar-default .navbar-collapse,
    html.pesu-dark-mode .footer,
    html.pesu-dark-mode .coursecontent-navigation-area,
    html.pesu-dark-mode .assessment-navigation-area {
      background-color: #252932 !important;
      border-color: #343944 !important;
      color: #e5e7eb !important;
    }
    html.pesu-dark-mode .navbar-default .navbar-nav > li > a,
    html.pesu-dark-mode .lefttogglemenulink,
    html.pesu-dark-mode .logo {
      color: #e5e7eb !important;
    }
    html.pesu-dark-mode .logo img {
      filter: invert(0.88) hue-rotate(180deg);
    }
    html.pesu-dark-mode .menu-left,
    html.pesu-dark-mode .navmenu-default,
    html.pesu-dark-mode .menu-left ul {
      background-color: #1f232b !important;
      border-color: #313641 !important;
    }
    html.pesu-dark-mode .menu-left ul li a,
    html.pesu-dark-mode .menu-left .menu-name {
      color: #cbd5e1 !important;
    }
    html.pesu-dark-mode .menu-left ul li.active > a,
    html.pesu-dark-mode .menu-left ul li:hover > a,
    html.pesu-dark-mode .menu-left ul li.active,
    html.pesu-dark-mode .menu-left ul li:hover {
      background-color: #2d3340 !important;
      color: #f3f4f6 !important;
    }
    html.pesu-dark-mode .panel,
    html.pesu-dark-mode .panel-default,
    html.pesu-dark-mode .panel-body,
    html.pesu-dark-mode .login-panel,
    html.pesu-dark-mode .login-banner,
    html.pesu-dark-mode .well,
    html.pesu-dark-mode .card,
    html.pesu-dark-mode .bg-white,
    html.pesu-dark-mode .events-announcements,
    html.pesu-dark-mode .info-contents,
    html.pesu-dark-mode .info-content-wrapper,
    html.pesu-dark-mode .announcements,
    html.pesu-dark-mode .announcements-inner,
    html.pesu-dark-mode .announcements-inner li,
    html.pesu-dark-mode .infonote_holder,
    html.pesu-dark-mode .link-preview,
    html.pesu-dark-mode a.link-preview,
    html.pesu-dark-mode .list-group-item,
    html.pesu-dark-mode .std-summary-wrapper .sems,
    html.pesu-dark-mode .std-summary-wrapper .std-lst-ctgry-wise .ctgry-wise-smry,
    html.pesu-dark-mode .std-summary-wrapper .std-lst-ctgry-wise .admisn-smry,
    html.pesu-dark-mode .frmele_wrapper,
    html.pesu-dark-mode .frmele_wrapper:nth-child(even),
    html.pesu-dark-mode .signup_wrapper .panel-frmgrp,
    html.pesu-dark-mode .signup_wrapper .panel-frmgrp .panel-body,
    html.pesu-dark-mode .elem-fullscreen-link,
    html.pesu-dark-mode fieldset.grp_frmfld {
      background-color: #22252c !important;
      border-color: #343944 !important;
      color: #e5e7eb !important;
    }
    html.pesu-dark-mode .highlight_snackbar,
    html.pesu-dark-mode .highlight_snackbar_info,
    html.pesu-dark-mode .snackinfo_contentwrap {
      background-color: #212a26 !important;
      border-color: #334a3f !important;
      color: #d1fae5 !important;
    }
    html.pesu-dark-mode .highlight_snackbar p,
    html.pesu-dark-mode .highlight_snackbar strong {
      color: #e2e8f0 !important;
    }
    html.pesu-dark-mode .info-heading,
    html.pesu-dark-mode .anc-text p {
      color: #e5e7eb !important;
    }
    html.pesu-dark-mode .published-date,
    html.pesu-dark-mode .announcements-inner .published-date {
      color: #9ca3af !important;
    }
    html.pesu-dark-mode .carousel-indicators li {
      border-color: #9ca3af !important;
      background-color: transparent !important;
    }
    html.pesu-dark-mode .carousel-indicators .active {
      background-color: #e5e7eb !important;
    }
    html.pesu-dark-mode .link-preview:hover,
    html.pesu-dark-mode a.link-preview:hover,
    html.pesu-dark-mode .announcements-inner li:hover {
      background-color: #2a2e38 !important;
    }
    html.pesu-dark-mode .panel-heading,
    html.pesu-dark-mode .panel-default > .panel-heading,
    html.pesu-dark-mode .panel-std-generic > .panel-heading,
    html.pesu-dark-mode .panel-footer,
    html.pesu-dark-mode .info_header,
    html.pesu-dark-mode .modal-header,
    html.pesu-dark-mode .modal-footer,
    html.pesu-dark-mode legend {
      background-color: #2a2e38 !important;
      border-color: #343944 !important;
      color: #f1f5f9 !important;
    }
    html.pesu-dark-mode .modal-content,
    html.pesu-dark-mode .modal-body,
    html.pesu-dark-mode .dropdown-menu,
    html.pesu-dark-mode .navbar-nav .dropdown .dropdown-menu {
      background-color: #22252c !important;
      border-color: #383e4b !important;
      color: #e5e7eb !important;
    }
    html.pesu-dark-mode .dropdown-menu > li > a {
      color: #d1d5db !important;
    }
    html.pesu-dark-mode .dropdown-menu > li > a:hover,
    html.pesu-dark-mode .navbar-nav .dropdown .dropdown-menu li a:hover {
      background-color: #2f3542 !important;
      color: #ffffff !important;
    }
    html.pesu-dark-mode .nav-tabs,
    html.pesu-dark-mode .nav-tabs-responsive,
    html.pesu-dark-mode .nav-tabs-white-bg {
      background-color: transparent !important;
      border-bottom-color: #343944 !important;
    }
    html.pesu-dark-mode .nav-tabs > li > a,
    html.pesu-dark-mode .nav-tabs-white-bg li a {
      background-color: #242830 !important;
      border-color: #343944 !important;
      color: #cbd5e1 !important;
    }
    html.pesu-dark-mode .nav-tabs > li > a:hover,
    html.pesu-dark-mode .nav-tabs-white-bg > li > a:hover {
      background-color: #2e3440 !important;
      color: #f8fafc !important;
    }
    html.pesu-dark-mode .nav-tabs > li.active > a,
    html.pesu-dark-mode .nav-tabs > li.active > a:focus,
    html.pesu-dark-mode .nav-tabs > li.active > a:hover,
    html.pesu-dark-mode .nav-tabs-white-bg > li.active > a,
    html.pesu-dark-mode .nav-tabs-white-bg > li.active > a:hover {
      background-color: #3b4454 !important;
      border-color: #4b5568 !important;
      color: #f8fafc !important;
    }
    html.pesu-dark-mode table,
    html.pesu-dark-mode .table,
    html.pesu-dark-mode .table > tbody > tr > td {
      background-color: #22252c !important;
      border-color: #343944 !important;
      color: #e5e7eb !important;
    }
    html.pesu-dark-mode .table > thead > tr > th,
    html.pesu-dark-mode .table > thead > tr > td {
      background-color: #2a2e38 !important;
      border-color: #383e4b !important;
      color: #f3f4f6 !important;
    }
    html.pesu-dark-mode .table-striped > tbody > tr:nth-of-type(odd) > td {
      background-color: #262a33 !important;
    }
    html.pesu-dark-mode .table-hover > tbody > tr:hover > td,
    html.pesu-dark-mode .table > tbody > tr:hover > td {
      background-color: #2e333e !important;
    }
    html.pesu-dark-mode .form-control,
    html.pesu-dark-mode input:not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]),
    html.pesu-dark-mode select,
    html.pesu-dark-mode textarea {
      background-color: #191c22 !important;
      border-color: #3b414e !important;
      color: #e5e7eb !important;
    }
    html.pesu-dark-mode .text-muted,
    html.pesu-dark-mode .control-label,
    html.pesu-dark-mode label,
    html.pesu-dark-mode .dataTables_info,
    html.pesu-dark-mode .dataTables_length,
    html.pesu-dark-mode .dataTables_filter {
      color: #9ca3af !important;
    }
    html.pesu-dark-mode a:not(.btn):not(.pesu-da-btn):not(.pesu-as-badge):not(.pqp-mini) {
      color: #9bb8d9 !important;
    }
    html.pesu-dark-mode .btn-default {
      background-color: #2c313b !important;
      border-color: #3e4554 !important;
      color: #e5e7eb !important;
    }
    html.pesu-dark-mode .btn-default:hover {
      background-color: #353b47 !important;
    }
    html.pesu-dark-mode .btn-primary,
    html.pesu-dark-mode .pagination > .active > a,
    html.pesu-dark-mode .pagination > .active > span {
      background-color: #445164 !important;
      border-color: #55647a !important;
      color: #f8fafc !important;
    }
    html.pesu-dark-mode .btn-primary:hover {
      background-color: #516076 !important;
    }
    html.pesu-dark-mode .pagination > li > a,
    html.pesu-dark-mode .pagination > li > span {
      background-color: #262a33 !important;
      border-color: #383e4b !important;
      color: #d1d5db !important;
    }
    html.pesu-dark-mode .close {
      color: #e5e7eb !important;
      opacity: 0.8;
    }
    html.pesu-dark-mode td[data-pesu-plan="1"][data-plan-colour="#0f7b3f"] { color: #4ade80 !important; }
    html.pesu-dark-mode td[data-pesu-plan="1"][data-plan-colour="#b42318"] { color: #f87171 !important; }
    html.pesu-dark-mode td[data-pesu-plan="1"][data-plan-colour="#b05a00"] { color: #fbbf24 !important; }
    #${DARK_NAV_ID}, ul.user-info > #${DARK_NAV_ID}{display:inline-flex !important;align-items:center;height:52px;margin-right:10px;list-style:none;vertical-align:middle;background:transparent !important;}
    #${DARK_BTN_ID}{appearance:none;display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:6px;border:1px solid #6b5733;background:#212226;color:#d3a963;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;vertical-align:middle;transition:background .14s ease,border-color .14s ease,color .14s ease;}
    #${DARK_BTN_ID}:hover{border-color:#d3a963;background:#2a2c31;color:#f0d3a2;}
    #${DARK_BTN_ID} svg{width:14px;height:14px;flex:0 0 auto;}
    html.pesu-dark-mode #${DARK_BTN_ID}{background:#212226;border-color:#6b5733;color:#d3a963;}
    html.pesu-dark-mode #${DARK_BTN_ID}:hover{background:#2a2c31;border-color:#d3a963;color:#f0d3a2;}
  `;
  (document.head || document.documentElement).appendChild(style);
}

function updateDarkButton() {
  const btn = document.getElementById(DARK_BTN_ID);
  if (!btn) return;
  btn.setAttribute("aria-pressed", currentDark ? "true" : "false");
  btn.title = currentDark ? "Switch to light mode" : "Switch to dark mode";
  const label = btn.querySelector("[data-pesu-dark-label]");
  if (label) label.textContent = currentDark ? "Light mode" : "Dark mode";
}

function ensureDarkNavToggle() {
  if (!chrome.runtime?.id) return;
  ensureDarkStyle();
  if (document.getElementById(DARK_NAV_ID)) return;

  const navList = document.querySelector("#pge_menu ul.navbar-right, nav.navbar ul.navbar-right");
  if (!navList) return;

  const li = document.createElement("li");
  li.id = DARK_NAV_ID;

  const btn = document.createElement("button");
  btn.id = DARK_BTN_ID;
  btn.type = "button";
  btn.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

  const span = document.createElement("span");
  span.setAttribute("data-pesu-dark-label", "1");
  span.textContent = currentDark ? "Light mode" : "Dark mode";
  btn.appendChild(span);

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const next = !currentDark;
    applyDark(next);
    try {
      chrome.storage?.local?.set({ [DARK_KEY]: next });
    } catch {
      /* preference still applies in this tab */
    }
  });

  li.appendChild(btn);
  navList.insertBefore(li, navList.firstChild);
  updateDarkButton();
}

function applyDark(on) {
  currentDark = !!on;
  ensureDarkStyle();
  document.documentElement.classList.toggle("pesu-dark-mode", currentDark);
  try {
    localStorage.setItem(DARK_KEY, currentDark ? "1" : "0");
  } catch {
    /* ignore */
  }
  updateDarkButton();
}

if (document.documentElement.classList.contains("pesu-dark-mode")) {
  currentDark = true;
}

if (chrome.runtime?.id && chrome.storage?.local) {
  chrome.storage.local.get({ [DARK_KEY]: false }, (res) => {
    if (chrome.runtime?.id) applyDark(res && res[DARK_KEY]);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[DARK_KEY]) return;
    applyDark(changes[DARK_KEY].newValue);
  });
}

function upgradePdfIframes() {
  // Stop cleanly if the extension was reloaded in the background
  if (!chrome.runtime?.id) {
    observer.disconnect();
    clearInterval(pollInterval);
    return;
  }

  const iframes = document.querySelectorAll(
    'iframe[src*="downloadslidecoursedoc"], iframe[id^="myIframe"]'
  );

  iframes.forEach((iframe) => {
    const rawSrc = iframe.getAttribute("src");
    if (!rawSrc || rawSrc.startsWith("chrome-extension://") || iframe.dataset.upgraded === "true") {
      return;
    }

    iframe.dataset.upgraded = "true";
    const cleanPdfUrl = new URL(rawSrc.split("#")[0], window.location.origin).href;
    const moduleName = window.ModuleName ? ModuleName.fromIframe(iframe, cleanPdfUrl) : "";
    iframe.src = chrome.runtime.getURL("viewer.html");

    iframe.addEventListener("load", () => {
      if (!chrome.runtime?.id) return;

      chrome.runtime.sendMessage(
        { action: "FETCH_SIGNED_PDF", url: cleanPdfUrl },
        (res) => {
          if (!res || !res.ok) {
            iframe.contentWindow.postMessage(
              {
                type: "PDF_ERROR",
                message: res?.error || "Background fetch failed",
                fallbackUrl: `${cleanPdfUrl}#view=FitH&toolbar=1&navpanes=1&scrollbar=1`
              },
              "*"
            );
            return;
          }

          const buffer = new Uint8Array(res.data).buffer;
          iframe.contentWindow.postMessage(
            { type: "PDF_BUFFER", buffer, name: moduleName, url: cleanPdfUrl },
            "*",
            [buffer]
          );
        }
      );
    }, { once: true });
  });
}

ensureDarkNavToggle();
upgradePdfIframes();
observer.observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["src"]
});