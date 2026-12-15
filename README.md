# PESU-BUDDY (PESU Academy extension)

A free Chrome / Edge / Brave extension (Manifest V3) that makes [PESU Academy](https://www.pesuacademy.com) easier to use every day: unlock and download course slides & materials cleanly, check past year question papers (PYQs), track assignment submissions, plan your 75% attendance with a day-by-day calendar, and use Dark Mode across the site.

---

## How to Install (1 Minute - No Coding Needed)

Works on **Google Chrome**, **Microsoft Edge**, **Brave**, and **Arc** (Desktop).

1. **Download the extension ZIP**
   Click here to download the latest version directly:
   [Download PESU-EXTENSION.zip](https://github.com/Shanks015/PESU-EXTENSION/archive/refs/heads/main.zip)
   *(Or on GitHub, click the green **Code** button -> **Download ZIP**.)*

2. **Extract (Unzip) the folder**
   - **Windows**: Right-click the downloaded `.zip` file -> **Extract All...** -> **Extract**.
   - **Mac**: Double-click the downloaded `.zip` file.
   - **Important**: Open the extracted folder until you see `manifest.json` inside it (sometimes Windows puts a folder inside another folder with the same name). Remember this inner folder!

3. **Turn on Developer Mode in your browser**
   - Open your browser and go to:
     - Chrome / Arc: `chrome://extensions`
     - Edge: `edge://extensions`
     - Brave: `brave://extensions`
   - Turn ON the **Developer mode** toggle (top-right corner in Chrome/Brave, bottom-left or left sidebar in Edge).

4. **Load the extension**
   - Click **Load unpacked** (top-left) and select the folder that contains `manifest.json`.
   - *(Tip: on Chrome/Brave you can also just drag and drop that folder directly onto the extensions page.)*

5. **Done!**
   - Open [https://www.pesuacademy.com](https://www.pesuacademy.com) and sign in - all tools appear automatically inside the site.

> **Note for keeping files clean**: Do not rename or move the extracted folder after loading it, or Chrome won't find it until you load it again. To **update** later, download the new ZIP, replace the files in the same folder, and click the refresh icon (`↻`) on the extension card in `chrome://extensions`.

---

## Tutorial: What You Can Do With This Extension

### 1. PDF & Slide Viewer + On-Demand OCR
Open any locked slide deck or document inside a course on PESU Academy.
- The locked iframe is replaced automatically with a full-width viewer showing the PDF right away.
- **Need to copy text from scanned/image slides?** Click **Try OCR** in the viewer toolbar. OCR runs locally on your machine using Tesseract (nothing is uploaded externally).
- **Download / Export**: Save the slides as a **PDF**, **Word (.docx)**, or **PowerPoint (.pptx)**, or click **Open** to view the file in a regular browser tab.

### 2. Bulk Course File Downloader (Units, Slides, Notes, QA, QB, MCQs)
Open any course page on PESU Academy.
- Click the **Download files** button in the top-right above the unit tabs.
- Choose which **Units** (e.g., Unit 1 & Unit 2) and **Categories** (`Slides`, `Notes`, `Assignments`, `QB`, `QA`, `MCQs`, `References`) you want.
- Click **Preview files** to check exact file counts first, or pick how to save and click **Download**:
  1. **One PDF per unit & category** - builds `Unit_1_Slides.pdf`, `Unit_1_Notes.pdf`, `Unit_1_QB.pdf`, etc. Locked PDFs are decrypted cleanly as crisp selectable PDFs.
  2. **One PDF for the whole course** - combines all PDFs into a single study file.
  3. **Keep files as they are (ZIP)** - saves every file individually organized into Unit/Category folders.
- **Extras handled automatically**:
  - **MCQs** are converted into clean, readable PDFs.
  - **External links and recorded video links** are saved neatly into `Links.txt` files under `Originals/` instead of being lost (AV Summary / live recorded video streams themselves are skipped to keep downloads fast and lightweight).
  - Non-PDF files (`.ipynb`, `.py`, `.csv`, `.pptx`, `.docx`, `.zip`) are preserved as-is inside `Originals/`.

### 3. Previous Year Question Papers (PYQs)
Go to **My Courses** in PESU Academy.
- Every course row has an inline **PYQs** link on the right.
- Click **PYQs** to search the PESU Digital Library automatically.
- **Smart matching**: Uses both your course code **and** subject name together (so reused course numbers from older subjects don't pollute your results, while older papers for your actual subject under earlier codes are still found).
- You can also type any course code, subject name, or both (e.g. `UQ26CA641A Data Science`) in the manual search box.
- Click **Open** to view a paper in a new tab or **Save** to download it directly to `Downloads/PESU_QPs/`. Click outside the popup or press `Esc` to close it.

### 4. Attendance Tracker, 75% Planner & Class Dates Calendar
Go to **My Attendance**.
- **`75% plan` column**: Automatically added next to every subject showing `Skip N hrs (~Xd)` in green or `Attend N hrs (~Xd)` in red (amber when you are above 75% but have no room to skip yet, with the classes needed to open up 1 hr of skip room), along with tooltips explaining your class pace and the impact of missing 1h or 2h.
- **Class-by-class dates per subject**: Click **Show dates** on any subject to inspect exact dates, class timings, and `Present` / `Absent` logs.
- **Class Dates calendar**: Pick any date on the calendar below the table to see every class held on that specific day and whether you attended or missed it.
- **If You Skip College... simulator**: Adjust how many days/classes you plan to skip to preview your updated overall and per-subject attendance percentages before taking leave.
- Attendance syncs automatically using your PESU session when you log in, so you don't have to keep re-entering OTPs.

### 5. Assignment Submission Tracker
Go to **Assignments**.
- Adds a **`My Status`** column with one-click filter pills (`Submitted`, `Saved Draft`, `Not Submitted`, `No File/Text`, `Resubmit`) and live due-date countdowns.
- Helps catch mistakes early: warns you if an assignment was saved as a draft without submitting, or marked submitted with no file/text attached.

### 6. Dark Mode
- Click **Dark mode / Light mode** directly in the top PESU Academy navigation bar (or toggle it in the extension popup).
- Uses a charcoal/slate-grey palette across dashboard cards, navigation, tables, and announcements, and remembers your preference automatically across logouts and future logins. PDFs keep their original slide colors for readability.

---

## Troubleshooting & FAQ

- **"Manifest file is missing or unreadable" when loading unpacked**: You selected the outer wrapper folder. Open inside one more level to pick the folder that directly contains `manifest.json`.
- **No `Download files` button or `PYQs` link yet**: Refresh the PESU Academy page (`Ctrl + R` / `Cmd + R`) once after installing or updating the extension.
- **Privacy & Safety**: Everything runs locally inside your browser. Login credentials used for background attendance sync are encrypted locally via WebCrypto AES-GCM and never sent anywhere outside PESU Academy / PESU Library endpoints.

---

## Project Structure

```text
.
├── manifest.json          # MV3 manifest (v1.0)
├── darkBoot.js            # Early dark-mode restore at document_start
├── content.js             # PDF iframe replacement + top-bar dark mode toggle/theme
├── background.js          # Service worker: downloads, library search, attendance sync, lib injection
├── attendance.js          # 75% plan column + class-pace calculations
├── attendanceDaily.js     # Day-by-day attendance log, calendar view, insights & skip simulator
├── assignments.js         # My Status column, filters & submission verification warnings
├── features.js            # MyCourses PYQ links, search modal & course update notifications
├── libraryPyq.js          # PESU library search, code + title AND matching & download
├── courseFiles.js         # Parallel course scanner, native PDF decryptor, MCQ PDF & ZIP builder
├── courseDownloader.js    # Download files button & interactive export panel
├── rules.json             # Narrow CORS rule for signed course file downloads
├── lib/pdf-lib.min.js     # PDF manipulation/merging (loaded lazily)
├── lib/jszip.min.js       # ZIP packaging (loaded lazily)
├── viewer.html / viewer.js# In-browser PDF viewer, on-demand OCR & export
├── exporter.js            # PDF / DOCX / PPTX export packager
├── naming.js              # Course & slide filename helpers
├── popup.html / popup.js  # Extension icon popup UI
├── pdf.min.js, pdf.worker.min.js
├── tesseract*.js, worker.min.js, tesseract-core.wasm
└── eng.traineddata        # Offline Tesseract English OCR model
```

## Development

- Syntax check any script: `node --check <file>.js`
- Build the share site and clean `PESU-Extension.zip`: `node site/build.cjs` (writes to `site/dist/`, ignored by git).
- Keep the extension root free of directories starting with `_` (Chrome reserves them during Load unpacked).

## Hosting on Vercel & Publishing on Edge Add-ons ($0)

1. **Deploy the install/tutorial website on Vercel (Free)**:
   - Connect `https://github.com/Shanks015/PESU-EXTENSION` in [Vercel](https://vercel.com) -> **Import Project** -> **Deploy**.
   - [vercel.json](vercel.json) runs `node site/build.cjs` automatically with zero `npm install` and publishes both the landing/tutorial page and a clean `PESU-Extension.zip` (`manifest.json` at root).
2. **Publish 1-Click on Microsoft Edge Add-ons (Free)**:
   - Run `node site/build.cjs` locally and upload `site/dist/PESU-Extension.zip` in [Microsoft Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/overview).
   - Once approved, paste your Edge Add-ons store URL into `"edgeStoreUrl"` inside `site/config.json` and push - the Vercel site automatically lights up the **Get 1-Click on Edge Add-ons** button.

## License

MIT
