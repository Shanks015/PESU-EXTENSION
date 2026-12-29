"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(__dirname, "dist");
const JSZip = require(path.join(ROOT, "lib", "jszip.min.js"));

// Exact runtime files needed to load the extension cleanly in Chrome/Edge/Brave
// and upload directly to Microsoft Edge Add-ons (manifest.json at ZIP root).
const EXTENSION_FILES = [
  "manifest.json",
  "darkBoot.js",
  "content.js",
  "background.js",
  "naming.js",
  "attendance.js",
  "attendanceDaily.js",
  "assignments.js",
  "features.js",
  "libraryPyq.js",
  "courseFiles.js",
  "courseDownloader.js",
  "rules.json",
  "popup.html",
  "popup.js",
  "viewer.html",
  "viewer.js",
  "exporter.js",
  "pyqViewer.html",
  "pyqViewer.js",
  "pdf.min.js",
  "pdf.worker.min.js",
  "tesseract.min.js",
  "worker.min.js",
  "tesseract-core.js",
  "tesseract-core.wasm",
  "tesseract-core.wasm.js",
  "eng.traineddata",
  "lib/pdf-lib.min.js",
  "lib/jszip.min.js",
  "icons/icon16.png",
  "icons/icon48.png",
  "icons/icon128.png",
];

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function main() {
  if (!fs.existsSync(DIST)) {
    fs.mkdirSync(DIST, { recursive: true });
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));

  const zip = new JSZip();
  for (const rel of EXTENSION_FILES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing required extension file: ${rel}`);
    }
    zip.file(rel, fs.readFileSync(abs));
  }

  const zipBuf = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  // The site is Edge-only, so the ZIP is not served publicly.
  // Keep it next to the site sources for store upload (v1.1).
  fs.writeFileSync(path.join(__dirname, "PESU-Extension.zip"), zipBuf);
  const publicZip = path.join(DIST, "PESU-Extension.zip");
  if (fs.existsSync(publicZip)) fs.rmSync(publicZip);

  const edgeUrl = String(config.edgeStoreUrl || "").trim();
  const repoUrl = String(config.githubRepoUrl || "https://github.com/Shanks015/PESU-EXTENSION").trim();
  const edgeActionHtml = edgeUrl
    ? `<a class="btn btn-primary edge-only" href="${escapeHtml(edgeUrl)}" target="_blank" rel="noopener">Get on Edge Add-ons</a>`
    : `<a class="btn btn-primary edge-only" href="#install">Get Extension</a>`;

  let html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  html = html
    .replace(/\{\{VERSION\}\}/g, escapeHtml(manifest.version || "1.0"))
    .replace(/\{\{ZIP_SIZE\}\}/g, escapeHtml(formatBytes(zipBuf.length)))
    .replace(/\{\{FILE_COUNT\}\}/g, String(EXTENSION_FILES.length))
    .replace(/\{\{GITHUB_URL\}\}/g, escapeHtml(repoUrl))
    .replace(/\{\{EDGE_STORE_URL\}\}/g, escapeHtml(edgeUrl || "#"))
    .replace(/\{\{EDGE_ACTION\}\}/g, edgeActionHtml);

  fs.writeFileSync(path.join(DIST, "index.html"), html, "utf8");

  // Extra pages: contact form and privacy policy.
  const contactEmail = String(config.contactEmail || "saishankar913@gmail.com").trim();
  const web3formsKey = String(config.web3formsKey || "").trim();
  for (const page of ["contact.html", "privacy.html"]) {
    const src = path.join(__dirname, page);
    if (!fs.existsSync(src)) continue;
    const pageHtml = fs
      .readFileSync(src, "utf8")
      .replace(/\{\{GITHUB_URL\}\}/g, escapeHtml(repoUrl))
      .replace(/\{\{CONTACT_EMAIL\}\}/g, escapeHtml(contactEmail))
      .replace(/\{\{WEB3FORMS_KEY\}\}/g, escapeHtml(web3formsKey));
    fs.writeFileSync(path.join(DIST, page), pageHtml, "utf8");
  }

  if (fs.existsSync(path.join(__dirname, "logo.png"))) {
    fs.copyFileSync(path.join(__dirname, "logo.png"), path.join(DIST, "logo.png"));
  }
  console.log(
    `Built site/dist: index.html, contact.html, privacy.html; ZIP for store upload: site/PESU-Extension.zip (${formatBytes(zipBuf.length)}, ${EXTENSION_FILES.length} files)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
