# Setsuha UI Sizes & Dimensions

> **Keep this file in sync:** Update this document whenever any UI size, padding, gap, border radius, font size, or layout margin changes. Avoid odd pixel numbers everywhere except `1px` borders/hairlines and the technical `1px` fixed-layout EPUB seam overlap.

---

## 1. Window (`src-tauri/tauri.conf.json`)

| Property | Value | Notes |
|---|---|---|
| Default size | `1100 × 750 px` | Saved & clamped on restart (`settings.json`) |
| Minimum size | `640 × 360 px` | Enforced in `tauri.conf.json` & `storage.rs` |
| Window chrome | `decorations: false`, `shadow: true` | Custom `32px` HTML title bar with Windows 11 rounded corners & shadow |
| Scrollbars | `scrollBarStyle: "fluentOverlay"` | Floating `0px` layout shift; overlay hit strip `20px` (PDF Continuous mode uses always-visible custom floating `.pdf-overlay-scrollbar` tracks: `12px` track strip, `6px`/`8px` pill thumb, `32px` min thumb, `2px` margin, `14px` corner clearance, `0px` layout shift) |

---

## 2. Merged Top Title Bar (`.toolbar` — `src/styles.css`, `index.html`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Bar (`.toolbar`) | `height: 32px` | `padding: 0` | `gap: 12px`; `z-index: 50` above slide-over drawers; 3-column grid (`minmax(max-content, 1fr) minmax(0, auto) minmax(max-content, 1fr)`); bottom `box-shadow: inset 0 -1px 0` (`1px` hairline) |
| Left group (`.toolbar-left`) | — | `padding-left: 12px` | `gap: 12px` |
| Brand group (`.titlebar-brand`) | — | — | `gap: 6px` |
| App icon (`.titlebar-app-icon`) | `20 × 20 px` | — | `border-radius: 4px` (source: `src-tauri/icons/64x64.png`) |
| App name (`.titlebar-app-name`) | — | — | `font-size: 12px`, `font-weight: 600` (`Setsuha`) |
| **Open file** button (`.primary-btn`) | `height: 24px` | `padding: 0 10px` | `gap: 6px`, `border-radius: 6px`, `font-size: 12px`, `border: 1px`, SVG icon `14 × 14 px`, tooltip `(Ctrl+O)` |
| Center group (`.toolbar-center`) | `width: 100%`, `min-width: 0` | — | `gap: 8px` (centered in bar; draggable title region) |
| Format badge (`.file-badge`) | — | `padding: 2px 6px` | `border-radius: 4px`, `font-size: 10px`, `line-height: 1.2`, `border: 1px` |
| File name (`.file-name`) | — | — | `font-size: 12px`, truncated with ellipsis |
| Right group (`.toolbar-right`) | — | — | `gap: 8px` |
| **Settings** button (`.settings-trigger-btn`) | `24 × 24 px` (`min-height: 24px`) | `padding: 0` | Icon-only (`.reader-icon-btn`), `border-radius: 6px`, `border: 1px`, SVG icon `14 × 14 px` |
| Caption buttons container (`.titlebar-window-controls`) | `height: 32px` | — | — |
| Minimize / Maximize / Close (`.titlebar-win-btn`) | `32 × 32 px` | `padding: 0` | `border-radius: 0`, SVG icon `12 × 12 px`, focus `outline: 2px` (`outline-offset: -2px`) |

---

## 3. Reading Area, Welcome Screen & Overlays (`src/styles.css`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Empty state (`.reading-area`) | `flex: 1` | `padding: 24px` | — |
| Active reader (`.reading-area.is-reading`) | `flex: 1` | `padding: 0` | — |
| Welcome card (`.reader-card`) | `max-width: 520px` | `padding: 28px 32px` | `gap: 10px`, `border-radius: 14px`, `border: 1px` |
| Welcome format tag (`.reader-format`) | — | `margin: 0` | `font-size: 12px` |
| Welcome title (`.reader-title`) | — | `margin: 0` | `font-size: 22px`, `line-height: 1.3` |
| Welcome message (`.reader-message`) | — | `margin: 0` | `font-size: 14px`, `line-height: 1.5` |
| Welcome meta (`.reader-meta`) | — | `margin-top: 4px` | `font-size: 12px` |
| Drag-and-drop overlay (`.drop-overlay`) | `inset: 14px` | — | `border-radius: 14px`, `border: 2px dashed`; `.drop-overlay-box` `font-size: 16px` |
| CBZ error card (`.cbz-page-error`) | `max-width: 440px` | `padding: 22px 26px` | `border-radius: 12px`, `border: 1px`, `font-size: 12px`, `line-height: 1.5` |

---

## 4. Pages, Outer Margins & Center Gutter (`src/styles.css`, `src/pdf.ts`, `src/cbz.ts`, `src/epub.ts`, `src/spread.ts`)

| Element | Value | Notes |
|---|---|---|
| Outer space around page / book sheet | `8px` on all 4 sides | `16px` total subtracted in Fit math (`VIEWPORT_PADDING = 16` in `src/pdf.ts`, `VIEWPORT_PADDING_PX = 16` in `src/cbz.ts`, `FXL_VIEWPORT_PADDING_PX = 16` in `src/epub.ts`, `REFLOW_OUTER_PADDING_PX = 8` in `src/spread.ts`); CSS `padding: 8px` on `.pdf-canvas-wrap`, `.cbz-canvas-wrap`, `.epub-fxl-canvas-wrap`, and `.epub-stage.is-reflowable` (collapses to `0` on Fit-locked axes so `margin: auto` centers without scrollbars) |
| Curl drag-start detection zone | Full reader viewport | Touch, pen, and unzoomed mouse Curl drags can start anywhere across the active reader viewport (including outer empty space around the book across PDF Paged, CBZ, FXL EPUB, and reflowable `#epub-viewport` with `touch-action: none`) |
| PDF Continuous scroll row gap (`PDF_CONTINUOUS_ROW_GAP_PX`) | `16px` vertical gap between stacked rows | Virtualized inside `#pdf-continuous-stage` (`margin: auto` when short, absolute `.pdf-page-slot.is-continuous-slot` tiles with `border-radius: 4px`, reusing `16px` spread gap on two-page rows) |
| Page outer corner radius | `border-radius: 4px` | Single pages, uniform spreads, and `.epub-reflow-sheet` (`.is-left` uses `4px 0 0 4px`, `.is-right` uses `0 4px 4px 0`) |
| Page card shadow | `0 4px 20px rgba(0, 0, 0, 0.18)` | Shared outer shadow on paired spreads |
| Gap between paired pages | `0px` | Fixed-layout EPUB `.is-right` uses `margin-left: -1px` over `.is-left`'s `1px` backing strip to prevent fractional-DPI seams |
| Center spine gutter crease | `--book-gutter-width: 16px` | `8px` (`--book-gutter-half`) on each facing inner edge |
| WebGL2 image viewport shells (`.cbz-viewport-shell`, `.epub-fxl-viewport-shell`, `.image-gl-canvas`) | `width: 100%`, `height: 100%`, `min-width: 0`, `min-height: 0` | `0px` margin/padding/radius; `.image-gl-canvas` `position: absolute; inset: 0; z-index: 0;` behind `.cbz-viewport` / `.epub-fxl-viewport` (`z-index: 1`); when `.is-webgl-active` / `.is-webgl-managed` is active, DOM page shadows/radius/gutters/images hide (`opacity: 0`) so WebGL2 renders `4px` corners, `16px` gutter, and `0 4px 20px` shadows pixel-identically |
| PDF link hover box (`.pdf-link-item`) | `border-radius: 2px` | Hover `outline: 1px` |

---

## 5. Reflowable EPUB Inner Layout (`src/epub-reflow-layout.ts`, `src/epub-reflow.ts`)

| Setting | Value | Notes |
|---|---|---|
| Base font size at `100%` (`BASE_FONT_PX`) | `18px` | User scale range `70%–220%` (`0.7–2.2`) in `10%` steps |
| Line / Character / Word spacing | `1.2–2.2` (`1.6` default), `+0.00–0.16 em`, `+0.00–0.40 em` | Configurable in Settings (`0.1`, `0.02 em`, `0.04 em` steps) |
| Top & bottom inner margin (`marginY`) | `Normal`: `36px` (`24px` when height `< 420px`) | `Compact` `24px`/`16px`, `Wide` `48px`/`32px`, `Extra` `60px`/`40px` |
| Two-page threshold (`TWO_PAGE_MIN_WIDTH`) | Sheet width `>= 240px` (Auto portrait vs square/landscape follows window size) | Auto uses 2 pages in square/landscape windows (`width >= height`) and 1 page in portrait windows (`width < height`); solo cover and solo trailing last page render on a centered half-width sheet (`.epub-reflow-sheet.is-solo-book-page`, `width: var(--reflow-solo-width, 50%)` inside `.epub-stage.is-reflowable` `justify-content: center`, slot left `0px`) |
| Two-page slot width | `floor(sheetWidth / 2)` (min `120px`) | `Normal` `padX`: `8.5%` (`20–64px`); `Compact` `5%` (`12–40px`); `Wide` `12.5%` (`28–96px`); `Extra` `16.5%` (`36–128px`); `colGap = padX * 2` |
| Single-page slot width | `Normal`: `62%` (`560–860px`), `padX`: `8%` (`20–64px`) | `Compact`: `74%` (`600–980px`, `5%`/`12–40px`); `Wide`: `54%` (`480–740px`, `11.5%`/`28–96px`); `Extra`: `46%` (`420–640px`, `15%`/`36–128px`) |

---

## 6. Bottom Reader Toolbar (`.pdf-toolbar` — shared by PDF, EPUB, and CBZ in `src/styles.css`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Bar (`.pdf-toolbar`) | `height: 32px` | `padding: 0 16px` (`0 8px` at `<= 840px`) | `gap: 8px` (`6px` at `<= 840px`); 3-column grid (`minmax(0, 1fr) auto minmax(0, 1fr)`); top `box-shadow: inset 0 1px 0` (`1px` hairline); switches to single-row flex at `<= 840px` where page indicator shrinks cleanly from `124px` down to `0`, and at `<= 720px` locks `.pdf-toolbar-left` and hides `.pdf-loading-indicator` so buttons never overlap or clip down to `640px` |
| Control group (`.pdf-control-group`) | — | — | `gap: 6px`, `flex-shrink: 0` |
| Standalone icon buttons (`.reader-icon-btn`) | `24 × 24 px` (`min-width: 24px`) | `padding: 0` | `border-radius: 6px`, `border: 1px`, `flex-shrink: 0`, SVG icon `14 × 14 px` (includes bottom-left First page / Home `#pdf-home-btn` / `#epub-home-btn` / `#cbz-home-btn` dimmed when already on page 1, Navigator `#pdf-thumbs-btn` / `#epub-thumbs-btn` / `#cbz-thumbs-btn` (`N`), Overview `#pdf-overview-btn` / `#epub-overview-btn` / `#cbz-overview-btn` (`O`), Table of Contents `#pdf-toc-btn` / `#epub-toc-btn` / `#cbz-toc-btn` dimmed when unavailable, Find in book `#pdf-search-btn` / `#epub-search-btn`, Continuous scroll `#pdf-scroll-btn` (`C`) right after Fit page, bottom-right icon Page view `#pdf-spread-group` / `#epub-spread-group` / `#cbz-spread-group` (`D` cycles Auto / Single / Double), Separate cover `#pdf-cover-btn` / `#cbz-cover-btn`, and CBZ LTR/RTL toggle `#cbz-dir-btn` between Separate cover and Gutter; Continuous scroll is omitted from `#settings-drawer`) |
| Pill groups (`.pdf-compact-group`) | `height: 24px` | `padding: 2px` | `gap: 2px`, `border-radius: 6px`, `border: 1px`, `flex-shrink: 0` (used for page stepper, zoom/font controls, and 3-icon `.page-view-segmented`) |
| Pill inner button base (`.pdf-compact-group .reader-btn`) | `height: 18px` (`min-height: 18px`) | — | `border-radius: 4px`, `border: none`, `font-size: 12px`, `flex-shrink: 0` |
| Pill inner icon buttons (`<`, `>`, `-`, `+`, Auto/Single/Double) | `22 × 18 px` (`min-width: 22px`) | `padding: 0` | SVG icon `14 × 14 px` |
| EPUB font step buttons (`.epub-font-step-btn`, `A-` / `A+`) | `26 × 18 px` (`min-width: 26px`) | `padding: 0 4px` | `font-size: 12px` |
| Zoom / Font `%` button (`.pdf-zoom-label`) | `42 × 18 px` (`min-width: 42px`) | `padding: 0 4px` | `font-size: 12px` |
| Page indicator — PDF & CBZ (`.pdf-page-info.page-jump-trigger`) | `min-width: 124px`, `height: 18px` | `padding: 0 6px` | `border-radius: 4px`, `font-size: 12px`, `line-height: 18px` |
| Page indicator — EPUB (`.epub-page-info.page-jump-trigger`) | `min-width: 124px`, `height: 18px` | `padding: 0 8px` | `border-radius: 4px`, `font-size: 12px`, `line-height: 18px` |
| Inline page-jump input (`.page-jump-input`) | `width: 124px`, `height: 18px` | `padding: 0 6px` | `border: 1px`, `border-radius: 4px`, `font-size: 12px`, `line-height: 18px` |
| Loading / RAM status (`.pdf-loading-indicator`) | — | — | `gap: 6px`, `font-size: 12px` |
| Loading spinner (`.pdf-spinner`) | `12 × 12 px` | — | `border: 2px`, `border-radius: 50%` |

---

## 7. Settings Slide-Over Drawer (`src/styles.css`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Backdrop (`.settings-backdrop`) | `top: 32px; right: 0; bottom: 0; left: 0;` | — | Leaves `32px` merged title bar clear |
| Drawer (`.settings-drawer`) | `top: 32px; bottom: 0; width: min(352px, calc(100vw - 24px))` | — | `border-left: 1px`, shadow `-10px 0 32px rgba(0, 0, 0, 0.2)`, `clip-path: inset(0 0 0 -64px)` (clips shadow below `32px` top bar), backdrop blur `50px` (only while `.is-open`) |
| Drawer header (`.settings-header`) | — | `padding: 12px 16px` | `gap: 12px`, `border-bottom: 1px` |
| Drawer title (`.settings-title`) | — | `margin: 0` | `font-size: 16px` |
| Drawer close button (`#settings-close-btn`) | `24 × 24 px` | `padding: 0` | Uses `.reader-icon-btn` (`border-radius: 6px`, icon `14 × 14 px`) |
| Drawer body (`.settings-body`) | — | `padding: 16px` | `gap: 20px` |
| Setting group (`.settings-group`) | — | `padding-top: 20px` (between groups) | `gap: 16px`, `border-top: 1px` divider between Book and App groups |
| Group title (`.settings-group-title`) | — | `margin: 0` | `font-size: 10px`, uppercase |
| Section (`.settings-section`) | — | — | `gap: 8px`; `.settings-section-head` `gap: 8px` |
| Section label (`.settings-label`) | — | `margin: 0` | `font-size: 14px` |
| Section hint (`.settings-hint`) | — | `margin: 0` | `font-size: 12px`, `line-height: 1.4` |
| Segmented track (`.settings-segmented`) | — | `padding: 2px` | `gap: 2px`, `border-radius: 8px`, `border: 1px` (used for 2/3/4-way controls including **Page turn** `None` / `Slide` / `Curl` under Book settings) |
| Segment button (`.settings-segment`) | `min-height: 30px` | `padding: 4px 8px` | `gap: 6px`, `border-radius: 6px`, `font-size: 12px`, icon `14 × 14 px`, focus `outline: 2px` (`outline-offset: 2px`), active shadow `0 2px 4px` + `1px` ring/inset |
| Page turn reduced-motion note (`#settings-page-turn-status`) | — | `margin-top: 2px`, `padding: 6px 10px` | Uses `.settings-inline-note`; shown only while `prefers-reduced-motion: reduce` suppresses animations |
| Typography reset button (`.settings-reset-btn`) | `height: 22px` | `padding: 0 8px` | `border-radius: 4px`, `border: 1px`, `font-size: 12px` |
| Typography list & row (`.settings-typo-list`, `.settings-typo-row`) | `min-height: 28px` | — | `gap: 8px` list / `gap: 12px` row; `.settings-sublabel` `font-size: 12px` |
| Font dropdown trigger (`.settings-dropdown-trigger`) | `width: 180px`, `height: 28px` | `padding: 0 8px 0 10px` | `gap: 8px`, `border-radius: 6px`, `border: 1px`, `font-size: 12px`, caret `12 × 12 px` |
| Font dropdown popup (`.settings-dropdown-menu`) | `width: 260px`, `max-height: 280px` | `padding: 4px` | `gap: 2px`, `border-radius: 8px`, `border: 1px`, shadow `0 8px 24px`, top offset `+4px`; group label `padding: 2px 10px`, `font-size: 10px`; option (`.settings-dropdown-option`) `min-height: 28px`, `padding: 4px 10px`, `border-radius: 6px`, `font-size: 12px` |
| Typography & margin steppers (`.settings-stepper`) | `width: 180px`, `height: 28px` | `padding: 2px` | `gap: 2px`, `border-radius: 6px`, `border: 1px`; `.settings-stepper-btn` `24 × 22 px` (`border-radius: 4px`, `font-size: 14px`); `.settings-stepper-value` `flex: 1`, `padding: 0 6px`, `font-size: 12px` |
| On/off toggle switch (`.settings-switch-row`, `.settings-switch`) | `40 × 20 px` switch | `padding: 2px` | row `gap: 12px`, `min-height: 28px`; switch `border-radius: 10px`, `border: 1px`; thumb (`.settings-switch-thumb`) `14 × 14 px`, shadow `0 2px 4px`, active travel `translateX(20px)` |
| Inline status/error note (`.settings-inline-note`) | — | `margin-top: 2px`, `padding: 6px 10px` | `border-radius: 6px`, `border: 1px`, `font-size: 12px`, `line-height: 1.4` |

---

## 8. Table of Contents Slide-Over Drawer (`src/styles.css`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Backdrop (`.toc-backdrop`) | `top: 32px; right: 0; bottom: 0; left: 0;` | — | Leaves `32px` merged title bar clear |
| Drawer (`.toc-drawer`) | `top: 32px; left: 0; bottom: 0; width: min(352px, calc(100vw - 24px))` | — | `border-right: 1px`, shadow `10px 0 32px rgba(0, 0, 0, 0.2)`, `clip-path: inset(0 -64px 0 0)` (clips shadow below `32px` top bar), backdrop blur `50px` (only while `.is-open`) |
| Drawer header (`.toc-header`) | — | `padding: 12px 16px` | `gap: 12px`, `border-bottom: 1px` |
| Drawer title (`.toc-title`) | — | `margin: 0` | `font-size: 16px` |
| Drawer close button (`#toc-close-btn`) | `24 × 24 px` | `padding: 0` | Uses `.reader-icon-btn` (`border-radius: 6px`, icon `14 × 14 px`) |
| Drawer body (`.toc-body`) | — | `padding: 8px` | Scrollable vertical tree |
| Tree row (`.toc-row`) | — | `padding-left: calc(depth * 14px)` | `gap: 4px` |
| Expand/collapse button (`.toc-toggle-btn`, `.toc-toggle-spacer`) | `20 × 20 px` | `padding: 0` | `border-radius: 4px`, SVG icon `12 × 12 px` (rotates `90deg` when expanded) |
| Chapter button (`.toc-item-btn`) | `min-height: 28px` | `padding: 4px 8px` | `gap: 8px`, `border-radius: 6px`, `font-size: 12px`, `line-height: 1.4`, active `inset 2px 0 0` accent bar |
| Chapter page badge (`.toc-item-page`) | — | — | `font-size: 12px`, `tabular-nums` |

---

## 9. Compact In-Book Search Bar (`.search-bar` — `src/styles.css`, `index.html`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Floating pill (`.search-bar`) | `bottom: calc(40px + var(--thumb-bottom-offset, 0px))`, `left: calc(16px + var(--thumb-left-offset, 0px))`, `width: 344px`, `max-width: calc(100vw - 32px - var(--thumb-left-offset, 0px))`, `height: 36px` | `padding: 0 6px` | `gap: 4px`, `border-radius: 8px`, `border: 1px`, shadow `0 4px 20px rgba(0, 0, 0, 0.2)`, backdrop blur gated to `.is-open` (clears open Left/Bottom thumbnail panel automatically) |
| Search icon (`.search-bar-icon`) | `20 × 20 px` | `margin-left: 2px` | SVG icon `14 × 14 px` |
| Query input (`.search-input`) | `flex: 1`, `min-width: 0`, `height: 24px` | `padding: 0 6px` | `border-radius: 4px`, `font-size: 12px`, `line-height: 24px` |
| Match counter (`.search-count`) | `flex-shrink: 0` | `padding: 0 4px` | `font-size: 12px`, `tabular-nums` |
| Prev / Next / Close buttons | `24 × 24 px` | `padding: 0` | Uses `.reader-icon-btn` (`border-radius: 6px`, icon `14 × 14 px`) |
| PDF 2D search highlight (`.pdf-search-highlight`) | `%` box over page | — | `border-radius: 2px`, active outline `0 0 0 1px` |

---

## 10. Custom Right-Click Context Menu (`.context-menu`, `.context-submenu` — `src/styles.css`, `index.html`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Primary menu (`.context-menu`) | `min-width: 216px`, `max-width: 280px` | `padding: 4px` | `gap: 2px`, `border-radius: 8px`, `border: 1px`, `z-index: 80`, shadow `0 8px 24px rgba(0, 0, 0, 0.22)`, `8px` viewport clamp margin, backdrop blur gated to `.is-open` / `.is-closing`; `110ms`/`140ms` open & `80ms` close (`4px` Y shift + `scale(0.96 -> 1 -> 0.98)`) with anchor-aware `transform-origin` |
| Submenu (`.context-submenu`) | `min-width: 168px`, `max-width: 240px` | `padding: 4px` | `z-index: 82`, `4px` horizontal overlap / `-4px` vertical offset beside parent item (flips left near right edge); `90ms`/`120ms` open & `70ms` close (`4px` directional X shift); triangular cursor trajectory safe zone (`240ms` dwell fallback, `4px` apex pad, `8px` edge pad) |
| Menu item (`.context-menu-item`) | `min-height: 28px`, `width: 100%` | `padding: 4px 8px` | `gap: 8px`, `border-radius: 6px`, `font-size: 12px`, `line-height: 1.4` |
| Left icon / check slot (`.context-menu-icon`) | `14 × 14 px` | — | SVG icon `14 × 14 px` |
| Right shortcut hint (`.context-menu-shortcut`) | — | `padding-left: 16px` | `font-size: 12px`, right-aligned via `margin-left: auto` |
| Submenu chevron (`.context-menu-caret`) | `12 × 12 px` | — | SVG icon `12 × 12 px` |
| Group divider (`.context-menu-separator`) | `height: 1px` | `margin: 4px 8px` | `1px` hairline border color |

---

## 11. Thumbnail Navigator Panel (`#thumbnail-panel` — `src/styles.css`, `src/thumbnails.ts`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Main reader wrapper (`.reader-main-frame`) | `flex: 1`, fills viewport above bottom toolbar | — | Flex row (`.thumbnail-panel.is-left`) or flex column (`.thumbnail-panel.is-bottom`) |
| Panel — left dock (`.thumbnail-panel.is-left`) | `width: 176px`, `height: 100%` | `margin-left: -176px` closed / `0` `.is-open` | `order: -1`, `200ms cubic-bezier(0.22, 1, 0.36, 1)` slide transition (right `1px` edge border painted on `.thumbnail-panel-header` + scrollbar track for symmetric rail centering) |
| Panel — bottom dock (`.thumbnail-panel.is-bottom`) | `width: 100%`, `height: 132px` | `margin-bottom: -132px` closed / `0` `.is-open` | `order: 1`, `border-top: 1px`, `200ms cubic-bezier(0.22, 1, 0.36, 1)` slide transition |
| Panel header — left (`.thumbnail-panel-header`) | `height: 32px` | `padding: 0 8px` | `gap: 6px`, `justify-content: space-between`, `border-bottom: 1px`, `border-right: 1px`, no title text (dock button top-left, close button top-right; `.reader-icon-btn` `24 × 24 px`) |
| Panel header rail — bottom (`.thumbnail-panel.is-bottom .thumbnail-panel-header`) | `width: 32px`, `height: 100%` | `padding: 8px 4px` | `flex-direction: column-reverse`, `justify-content: space-between`, `border-bottom: none`, `border-right: 1px` (close button top-left, dock-left button bottom-left corner) |
| Virtualized strip viewport (`.thumbnail-strip-viewport`) | `flex: 1` | `8px 6px` (left) / `6px 8px` (bottom) | Always-visible `12px` separated scrollbar rail (`overflow-y: scroll` left / `overflow-x: scroll` bottom, matching panel background with `1px` divider borders, `4px` inset border yielding a centered `4px` thin pill, `6px` thumb radius, `28px` min thumb length; `THUMB_LEFT_STRIDE_PX = 164px`, `THUMB_BOTTOM_STRIDE_PX = 116px`, `THUMB_VIRTUAL_OVERSCAN = 4`) |
| Card — left dock (`.thumbnail-panel.is-left .thumbnail-card`) | `width: 100%`, `height: 156px` | `padding: 4px` | `gap: 4px`, `border-radius: 8px`, focus `outline: 2px` (`outline-offset: -2px`) |
| Card — bottom dock (`.thumbnail-panel.is-bottom .thumbnail-card`) | `width: 108px`, `height: 100%` | `padding: 4px` | `gap: 4px`, `border-radius: 8px`, focus `outline: 2px` (`outline-offset: -2px`) |
| Preview stage (`.thumbnail-preview-stage`) | Left max `138 × 124 px`; bottom max `96 × 74 px` | frame `padding: 2px` | `border-radius: 4px` (frame `6px`), shadow `0 2px 8px rgba(0, 0, 0, 0.16)`, active ring `0 0 0 2px var(--color-accent)` |
| Paired thumbnail gutter (`.thumbnail-preview-stage.is-paired.has-gutter::after`) | `width: 6px`, `height: 100%` | — | Centered `left: 50%`, `--book-gutter-full` |
| Page label (`.thumbnail-card-label`) | — | — | `font-size: 12px`, `tabular-nums` |

---

## 12. Full-Window Thumbnail Overview View Mode (`#thumbnail-overview` — `src/styles.css`, `src/thumbnail-overview.ts`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Overview view container (`.thumbnail-overview`) | `position: absolute; inset: 0;` inside `.reading-area` (`z-index: 8`, `role="region"`) | — | `background: transparent` sitting directly on the app's Mica/Acrylic/solid backdrop (hides active reader with `visibility: hidden` + `pointer-events: none` outside zoom animations; leaves `32px` top bar clear; hides floating search bar; `.reader-main-frame.is-overview-zooming` opens `overflow: visible` during zoom-out; `.is-animating` hides scrollbar thumb and disables pointer events) |
| Overview header (`.thumbnail-overview-header`) | `height: 32px` | `padding: 0 16px` | `gap: 12px`, `background: var(--color-surface)`, `border-bottom: 1px`, `.thumbnail-overview-meta` `gap: 8px` (no title text), count `font-size: 12px`, RTL badge `padding: 2px 6px`, `border-radius: 4px`, `font-size: 10px`, `border: 1px`, close button `24 × 24 px` |
| Overview grid wrapper & decoupled scrollbar (`.thumbnail-overview-body`, `#thumbnail-overview-scrollbar`) | `flex: 1`, `overflow: hidden` wrapper; sibling `.pdf-overlay-scrollbar.is-vertical` (`12px` track strip, `6px`/`8px` pill thumb, `32px` min thumb, `2px` margins, `0px` layout shift) | Native `.thumbnail-overview-viewport::-webkit-scrollbar` stays hidden (`scrollbar-width: none`) so Zoom Out animates cleanly; `#thumbnail-overview-scrollbar` stays at `opacity: 0` during `.is-animating` and fades in over `160ms` afterwards |
| Virtualized grid viewport (`.thumbnail-overview-viewport`) | `flex: 1`, fills `.thumbnail-overview-body` | Grid inner padding `24px` horizontal / `20px` vertical (`OVERVIEW_PADDING_X_PX` / `OVERVIEW_PADDING_Y_PX`) | `gap: 16px` (`OVERVIEW_GAP_PX`); `0px` layout shift keeps the grid centered horizontally; `OVERVIEW_OVERSCAN_ROWS = 2` |
| Responsive grid tile (`.thumbnail-overview-card`) | Single min col `168px` × base row `232px` (max `10` cols); paired spread and landscape-majority books min col `236px` × base row `208px` (max `7` cols); when capped at max cols on wide/4K screens, even `cardWidth` fills width and even `cardHeight` scales proportionally up to `1.35×` stage height (e.g. `344 × 268 px` paired/landscape / `236 × 300 px` single at `2560px`) | `padding: 8px` | `gap: 4px`, `border-radius: 8px`, focus `outline: 2px` (`outline-offset: -2px`), active preview shadow `0 0 0 2px var(--color-accent), 0 4px 12px rgba(0, 0, 0, 0.22)` |
| Overview EPUB text card (`.thumbnail-overview-card .thumbnail-text-card`) | Fills aspect stage | `padding: 10px 12px` | `gap: 6px`, title `font-size: 12px`, excerpt `font-size: 10px` |
| Overview zoom transition & cold-page flight (`#thumbnail-overview-flight`) | Full-window camera zoom (`300 ms`); fallback hero `position: absolute; top: 0; left: 0;` (`z-index: 9`, `transform-origin: 50% 50%`) | — | Pure `transform` (`300 ms`) + split `opacity` (`140 ms`) with `fill: "backwards"` + 2-frame deferred reader hide teardown and no 4K `clip-path` mask on `readerAnimEl`; zoom-in waits up to `240 ms` to animate the high-res live reader directly; cold slow pages fall back to `#thumbnail-overview-flight` (`border-radius: 4px` counter-scaled, shadow `0 4px 20px rgba(0, 0, 0, 0.18)`) dissolving over `60 ms` after target settle (`120 ms` max wait) |

---

## 13. Rounded Tooltips (`.app-tooltip` — `src/tooltip.ts`, `src/styles.css`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Floating tooltip (`.app-tooltip`) | `max-width: 280px` | `padding: 4px 8px` | `border-radius: 6px`, `border: 1px`, `font-size: 12px`, `line-height: 1.4`, `white-space: pre-line`, shadow `0 4px 16px rgba(0, 0, 0, 0.2)`, `z-index: 120`, `8px` viewport clamp (`TOOLTIP_VIEWPORT_MARGIN_PX`), `6px` anchor gap (`TOOLTIP_GAP_PX`) |

---

## 14. Page-Turn Animation Layers (`src/styles.css`, `src/page-turn.ts`, `src/paper-curl-gl.ts`)

| Element | Size / Dimensions | Padding / Margin | Gap / Radius / Font / Border |
|---|---|---|---|
| Animation host (`.page-turn-host`) | Stage-matched box | `margin: 0` | `overflow: hidden`, `transform-style: preserve-3d`, dynamic GPU `perspective: 1600px` (`Curl`) |
| Outgoing clone/layer (`.page-turn-outgoing`) | `position: absolute`, `--turn-top`, `--turn-left` | `margin: 0` | `pointer-events: none`, `will-change: transform, clip-path` (`220 ms` Slide / `320 ms` Curl; `90 ms` burst) |
| Incoming active layer (`.page-turn-incoming`) | Stage-matched box | — | `will-change: transform, clip-path` (cleared cleanly on `finish` / `cut` / `cancel`) |
| Book-opening / closing curl geometry (`computeBookCoverCurlFrame`, `applyDomBookCoverCurlFrame`) | Spine glides linearly between centered solo edge and spread spine; `deskFootprint` expands/shrinks continuously | `gutterOpacity` fades `0 ↔ 1` smoothly | Outer corners morph smoothly `[4, 4, 4, 4] ↔ [4, 0, 0, 4]` / `[0, 4, 4, 0]`; cast shadow restricted to landing book side (`shadowSides`); `.epub-reflow-sheet.is-gl-curl-turning` sets transparent background/shadow while WebGL2 renders the desk shadow |
| Curl lip & cast shadow (`.page-turn-curl-edge`, `.page-turn-curl-shadow`, `.page-turn-two-page-sheen`) | `position: absolute; top: 0; left: 0; bottom: 0; z-index: 6` | — | Paper lip shadows (`-4px 0 12px`, `2px 0 8px` / mirrored for `left`), `pointer-events: none`, disabled cleanly under `@media (prefers-reduced-motion: reduce)` |
