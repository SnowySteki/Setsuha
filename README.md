<p align="center">
  <img src="Setsuha.png" alt="Setsuha icon" width="88" />
</p>

<h1 align="center">Setsuha</h1>

<p align="center">
  A fast, calm, translucent book and comic reader for Windows 11.<br />
  Supports <strong>EPUB</strong> (reflowable &amp; fixed-layout), <strong>PDF</strong>, and <strong>CBZ</strong>.
</p>

<p align="center">
  <strong>Version 1.0.1</strong> · Licensed under <a href="LICENSE">AGPL-3.0-only</a>
</p>

<p align="center">
  <img src="screenshots/epub.png" alt="Setsuha two-page EPUB spread with translucent Windows 11 Mica titlebar" width="900" />
</p>

---

## Transparency

This is a personal free-time vibe-coding project. Issues and feature requests may not be fixed quickly, or ever. If you need a change, you may need to fork the project and implement it yourself.

The code was generated and iterated in **Google Antigravity** using:

- Gemini 4 Neon, Argon, and Hydrogen
- Claude Opus 5.5 and Sonnet 5.5

The human project owner directed the requirements, tested behavior, chose the design decisions, and requested changes, but did not manually write any lines of source code. The current app logo is experimental and is **not** AI-generated.

---

## Why I Built Setsuha

I made Setsuha because every book, PDF, and manga reader I tried on Windows felt horrible — either sluggish on large files, cluttered with noisy toolbars, inconsistent between EPUB/PDF/CBZ, or missing basic comforts like clean two-page spreads, smooth zoom, and native Windows 11 translucency.

Setsuha focuses on getting out of the way so the book takes center stage, while staying fast even on large multi-hundred-megabyte illustrated books and manga volumes.

<p align="center">
  <img src="screenshots/pagecurl.png" alt="Setsuha 3D page curl and Thumbnail Navigator sidebar" width="900" />
</p>

<p align="center">
  <img src="screenshots/overview.png" alt="Setsuha Thumbnail Overview grid with glass backdrop" width="900" />
</p>

---

## Features

- **Formats:**
  - **EPUB:** Reflowable books with customizable themes, fonts, font size, line height, and margins — plus Fixed-Layout EPUBs with exact spread pairing.
  - **PDF:** Sharp GPU-rendered pages powered by PDFium, selectable text, clickable internal/external links, in-document search (`Ctrl+F`), Fit-to-Screen or Continuous scroll, and crisp zoom up to 4K+.
  - **CBZ:** Comic and manga archives with crisp image scaling, two-page spread pairing, and right-to-left (RTL) reading direction.
- **Calm Translucent UI:** Windows 11 backdrop effects (**Mica**, **Mica Alt**, **Acrylic**, or **None**) and floating frosted-glass controls that auto-hide during reading.
- **Two-Page Spreads & 3D Page Curl:** Automatic cover centering, page view switching (`D`), optional WebGL2 3D page-turn animation in Settings, and RTL/LTR reading direction (auto-detected from EPUB metadata or toggled from the right-click context menu).
- **Thumbnail Navigator & Overview:** Quick visual sidebar (`N`, **on by default** and remembered across sessions without locking its dock side) plus a full-window Overview grid (`O`) and Table of Contents (`T`).
- **Reading Progress & Resume:** Remembers your page/location, zoom, view preferences, and reading progress locally on your PC.
- **Themes & Appearance:** **System**, **Light**, and **Dark** app themes, plus an independent **Match app**, **Light**, or **Dark** EPUB page theme.

---

## Download & Install (Windows 11)

Download either build from the [Releases page](https://github.com/SnowySteki/Setsuha/releases):

- **Installer (`Setsuha_1.0.1_x64-setup.exe`):** Uses a single setup screen where you can toggle:
  - **Start Menu shortcut** (checked by default)
  - **Desktop shortcut** (checked by default)
  - **Register Windows file associations** for `.epub`, `.pdf`, and `.cbz` (all checked by default, expandable if you only want certain file types)
- **Portable ZIP (`Setsuha_1.0.1_x64-portable.zip`):** Extract anywhere (even onto a USB drive) and run `setsuha.exe` — no installation needed. Includes `portable.txt` so Setsuha keeps all settings, reading progress, caches, and WebView2 browser data inside a local `data\` folder next to `setsuha.exe` without touching Windows AppData.

### Windows SmartScreen & Code Signing

Pre-built release binaries are currently **unsigned** while Setsuha's application for free open-source code signing is under review, so Windows Defender SmartScreen will likely display **"Windows protected your PC"** the first time you run the installer or portable app.

> Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/) *(application pending)*. See [`CODE_SIGNING.md`](CODE_SIGNING.md) for our Code Signing Policy.

If you downloaded the file directly from the official GitHub Releases page:
1. Verify the **SHA-256 checksum** (`SHA256SUMS.txt` on the release page) matches your downloaded file.
2. Click **More info** -> **Run anyway** in the SmartScreen prompt.

If you prefer not to run unsigned binaries, you can review the source code and build the app yourself (see **Building from Source** below).

---

## Platforms

- **Windows 11 (22H2+):** Supported in v1.0.1.
- **macOS:** Planned later, when I can buy a Mac to build and test natively.
- **Linux:** Planned later, when I can learn more about Linux packaging and testing.

---

## Future Plans & Feedback

Planned improvements for upcoming updates include:
- Further performance tuning and bug fixing
- Bookmarks, highlights, and annotations
- Possibly more file formats and quality-of-life features later

If you run into a bug or have feedback or suggestions, feel free to open an [issue](https://github.com/SnowySteki/Setsuha/issues) — I'd love to hear what would make Setsuha better for you.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+O` | Open book (`.epub`, `.pdf`, `.cbz`) |
| `Arrow Keys` / `Space` / `PageUp` / `PageDown` | Next / previous page or spread (hold `Space` + drag to pan when zoomed) |
| `Home` / `End` | Jump to first / last page |
| `N` | Toggle Thumbnail Navigator |
| `O` | Toggle Thumbnail Overview grid |
| `T` | Toggle Table of Contents |
| `Ctrl+G` | Jump to page number |
| `Ctrl+F` | Find in book (PDF & EPUB) |
| `D` | Cycle Page view (Auto / Single / Double page) |
| `F` | Toggle Fit to window (PDF / CBZ / Fixed-Layout EPUB) |
| `C` | Toggle Continuous scroll (PDF) |
| `G` | Toggle Center gutter |
| `Ctrl+=` / `Ctrl+-` | Zoom in / out (or EPUB text size) |
| `Ctrl+0` | Reset zoom or EPUB text size (100%) |
| `R` | Reload current page |
| `Ctrl+,` | Open Settings |
| `Esc` | Close active overlay, menu, or drawer |

---

<details>
<summary><strong>Building from Source</strong></summary>

### Prerequisites

- **Windows 11** with **Microsoft Edge WebView2 Runtime** (pre-installed on Windows 11)
- **Node.js** (LTS) & npm
- **Rust** toolchain (`rustup`, MSVC build tools)

### Commands

```powershell
# 1. Install frontend dependencies
npm install

# 2. Run in development mode
npm run tauri dev

# 3. Typecheck, clippy, and fast tests
npm run check
node --test scripts/*.test.mjs
cargo test --manifest-path src-tauri/Cargo.toml

# 4. Build the release NSIS installer
npm run tauri build
```

### Architecture & Technical Notes

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — Frontend/backend modules, data flow, and caching model
- [`DECISIONS.md`](DECISIONS.md) — Engineering decisions and measured tradeoffs
- [`docs/pdf.md`](docs/pdf.md) — PDF rendering, worker pipeline, and memory guardrails
- [`docs/ui-dimensions.md`](docs/ui-dimensions.md) — UI spacing, typography, and layout token reference

</details>

---

## Credits & License

Built with [Tauri](https://tauri.app/), Rust, Windows WebView2, and [PDFium](https://pdfium.googlesource.com/pdfium/).

Setsuha is free software licensed under the **GNU Affero General Public License v3.0 only** ([`LICENSE`](LICENSE)).
