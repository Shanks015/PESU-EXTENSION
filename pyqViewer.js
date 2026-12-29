(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const sourceUrl = params.get("url") || "";
  const title = params.get("title") || "Question paper";

  const titleEl = document.getElementById("title");
  const statusEl = document.getElementById("status");
  const bootEl = document.getElementById("boot");
  const bootTitleEl = document.getElementById("bootTitle");
  const frame = document.getElementById("frame");
  const saveBtn = document.getElementById("save");

  document.title = title + " - PESU-BUDDY";

  function showError(message) {
    document.body.classList.remove("busy");
    document.body.classList.add("failed");
    if (bootEl) {
      bootEl.classList.remove("gone");
      bootEl.classList.add("error");
    }
    if (bootTitleEl) bootTitleEl.textContent = "Could not load paper";
    statusEl.textContent = message || "Could not load this paper.";
    statusEl.classList.add("err");
    if (sourceUrl) {
      const wrap = document.createElement("div");
      const link = document.createElement("a");
      link.className = "link";
      link.href = sourceUrl;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Open the original link";
      wrap.appendChild(link);
      statusEl.appendChild(wrap);
    }
  }

  function safeFileName(value) {
    // Mirrors features.qpFileName: regex literals, not string-escaped copies —
    // the previous version (/\\[…/) matched literal backslashes, so bracket
    // groups and whitespace collapsing never happened.
    const base = String(value || "")
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/[<>:"/\\|?*]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .trim();
    return `${base || "question-paper"}.pdf`;
  }

  if (!sourceUrl) {
    showError("No paper link was given.");
    return;
  }

  titleEl.textContent = title;

  chrome.runtime.sendMessage({ action: "FETCH_SIGNED_PDF", url: sourceUrl }, (res) => {
    if (chrome.runtime?.lastError || !res || !res.ok) {
      showError((res && res.error) || (chrome.runtime?.lastError && chrome.runtime.lastError.message) || "Could not load this paper.");
      return;
    }
    try {
      const blob = new Blob([new Uint8Array(res.data)], { type: "application/pdf" });
      const blobUrl = URL.createObjectURL(blob);
      document.body.classList.remove("busy");
      if (bootEl) bootEl.classList.add("gone");
      statusEl.hidden = true;
      frame.classList.add("show");
      frame.src = blobUrl;

      const fileName = safeFileName(title);
      saveBtn.disabled = false;
      saveBtn.addEventListener("click", () => {
        chrome.downloads.download({ url: blobUrl, filename: `PESU_QPs/${fileName}`, saveAs: false }, (id) => {
          if (chrome.runtime.lastError || id === undefined) {
            saveBtn.textContent = "Save failed";
            return;
          }
          saveBtn.textContent = "Saved";
          setTimeout(() => { saveBtn.textContent = "Save PDF"; }, 1500);
        });
      });
    } catch (err) {
      showError(err.message || "Could not show this paper.");
    }
  });
})();
