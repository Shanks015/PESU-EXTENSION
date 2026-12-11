# PESU Auto PDF Unlocker

A Chrome extension (Manifest V3) that replaces the locked PDF iframes on
[PESU Academy](https://www.pesuacademy.com) with a full-featured, in-browser
viewer: selectable text, automatic OCR, download in multiple formats, a
dark-mode toggle for the site, and a 75% attendance helper.

## Features

- **Selectable text on locked PDFs** - fetches the signed PDF in the
  background and renders it with PDF.js, so you can select/copy text.
- **Automatic OCR** - runs Tesseract.js locally on slides that have no text
  layer, so even scanned/image PDFs become searchable.
- **Download queue during OCR** - downloads requested while OCR is running
  are queued and exported automatically once every page has text, so no
  slide is saved without a text layer. Formats: PDF, Word (.docx),
  PowerPoint (.pptx).
- **Open in a new tab** - opens the already-fetched PDF bytes in the
  browser's native PDF viewer.
- **Dark mode for the website** - the extension popup applies a dark theme
  to PESU Academy pages. PDF documents keep their original colours.
- **75% attendance helper** - adds a `75% plan` column next to attendance
  tables showing `Skip N hrs` (when at/above 75%) or
  `Attend N hrs` (when below 75%).
- **PYQ search by course code** - an inline "PYQs" link on each MyCourses
  row; each course is searched by its code (UE20CS301 -> library
  subject key CS301), listing every question paper of that subject, following
  the library's result pages until every paper is in. Records the library
  doesn't mark as question papers (general books) are filtered out. Every
  result has a
  **View** button (opens the paper's PDF in a new tab) and a **Download**
  button (saves it straight to `Downloads/PESU_QPs/`).
- **Bulk course-file downloads** - a **Download** tab beside the course unit
  tabs opens a panel to pick units, pick Slides / Notes / Assignments / QB /
  QA / MCQs / References, and save them in one of three shapes: one merged PDF
  per unit *and* category (`Unit_1_Slides.pdf`, `Unit_1_QB.pdf`, ...), one PDF
  for the whole course, or every original file in a folder per unit and
  category. Preview shows the counts before anything is saved. Non-PDF files
  are never dropped; they are kept in `Originals/` inside the ZIP.
- **Update notifications** - desktop notifications when a course page gains
  new slides/assignments.

## Installation (unpacked)

1. Clone or download this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the repository folder.
4. Visit `https://www.pesuacademy.com` - the extension activates
   automatically.

> Note: the folder must not contain files whose names start with `_`
> (Chrome reserves them). The published tree is clean.

## Usage

- Open any course slide/PDF on PESU Academy. The locked iframe is replaced
  by the viewer.
- Use the toolbar: **Open** (new tab), **Download** (PDF/DOCX/PPTX menu),
  **Try OCR** (force OCR), zoom controls.
- Toggle **Dark mode** from the extension popup.
- On the attendance page, the `75% plan` column appears automatically.
- On **MyCourses**, click the **PYQs** link on a course row to list its
  question papers, searched by course code. Use
  **View** to read a paper in a new tab or **Download** to save it as
  `PESU_QPs/<title>.pdf`.
- Open a course, then click the **Download** tab beside the unit tabs. Choose
  units and categories, pick a save shape, and use **Preview files** first if
  you want to check the counts. The finished PDF/ZIP lands in your browser's
  Downloads folder.

## PYQ search - how it works

Searching is done against the PESU library (`http://14.143.33.149`), the
same digital-library backend PESU-MAX uses, from the service worker - no
library website is opened. The library catalogues each question paper under
the *subject* part of the course code: `UE20CS301` is filed as `(CS301)`,
`UE24CS251A` as `(CS251)`. The extension strips the scheme prefix and
section suffix to build the subject key, searches the Digital Library
category for `KEY)`, filters results by their trailing catalogue code,
drops records not marked as question papers, and follows result pages so
every paper of the subject is listed. If no code match exists it falls back
to a title query and says so in the panel. **View** opens the paper's PDF
straight from the library, and **Download** saves
`PESU_QPs/<title>.pdf` without visiting the catalogue. (Course-code mapping
approach adapted from [ndigvijay/PESU-MAX](https://github.com/ndigvijay/PESU-MAX).)

## Course downloads - how it works

The downloader uses the student-side course endpoints
(`studentProfilePESUAdmin?actionType=42/43/60`) with the page's session and
`_csrf` token, so it does not open or navigate the course for every unit. The
old `/Academy/a/i/getCourse*` endpoints are admin-only and are not used; if the
student endpoints stop answering, it falls back to clicking the unit tabs and
reading the class rows from the page, then restores the tab you started on.

Section IDs default to PESU Academy's current mapping (Slides 2, Notes 3,
Assignments 5, QB 6, QA 7, MCQs 8, References 9) and are corrected from the
section labels on the page when they can be read. A category with no files is reported
as such rather than treated as an error. Files are fetched sequentially with a
small delay, retried once, and capped at 420 MB per run. The signed file host is
given a narrow CORS exception via `rules.json`; a background byte-fetch is used
as a fallback for small files.

Only PDFs are merged. PPTX/DOCX/images are kept byte-for-byte under
`Originals/`; if a merge selection has no usable PDFs, the same bytes are
rebuilt as the normal folder-per-unit/category ZIP instead of being refetched.

## Project structure

```
.
├── manifest.json          # MV3 manifest (v4.7)
├── background.js          # service worker: OPEN_TAB, DOWNLOAD_URL,
│                          #                 FETCH_SIGNED_PDF, library searches,
│                          #                 lazy PDF/ZIP helpers, byte fallback
├── libraryPyq.js          # PESU library login/search/download backend
├── content.js             # content script: PDF iframe upgrade + dark mode
├── attendance.js          # 75% attendance helper column
├── features.js            # PYQ search by course code (view/download) +
│                          #                 update notifications
├── courseFiles.js         # unit/class discovery, link parsing, merge + ZIP
├── courseDownloader.js    # Download tab + hand-made download panel
├── rules.json             # CORS exception for signed course files
├── lib/pdf-lib.min.js     # PDF merging (loaded only when needed)
├── lib/jszip.min.js       # ZIP packing (loaded only when needed)
├── viewer.html / viewer.js# in-browser PDF viewer + OCR + export
├── exporter.js            # PDF/DOCX/PPTX packaging
├── naming.js              # slide/module name helpers
├── popup.html / popup.js  # popup UI (dark mode toggle)
├── pdf.min.js, pdf.worker.min.js
├── tesseract*.js, worker.min.js, tesseract-core.wasm
└── eng.traineddata.gz     # Tesseract language data
```

## Development

- Syntax check: `node --check <file>.js`
- The viewer is testable locally with the harness in
  `C:\Users\saish\AppData\Local\Temp\opencode\viewer-test` (not part of repo).
- Keep the working tree free of files starting with `_`.

## License

MIT (add your preferred license here).
