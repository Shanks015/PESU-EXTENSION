// Applies persisted dark-mode class at document_start so logins and navigation
// stay in the chosen theme immediately without a light flash.
(function () {
  "use strict";
  const DARK_KEY = "pesuDark";

  function setClass(on) {
    document.documentElement.classList.toggle("pesu-dark-mode", !!on);
  }

  try {
    if (localStorage.getItem(DARK_KEY) === "1") {
      setClass(true);
    }
  } catch {
    /* ignore storage access errors */
  }

  try {
    if (chrome.runtime?.id && chrome.storage?.local) {
      chrome.storage.local.get({ [DARK_KEY]: false }, (res) => {
        if (!chrome.runtime?.id) return;
        const on = Boolean(res && res[DARK_KEY]);
        setClass(on);
        try {
          localStorage.setItem(DARK_KEY, on ? "1" : "0");
        } catch {
          /* ignore */
        }
      });
    }
  } catch {
    /* ignore */
  }
})();
