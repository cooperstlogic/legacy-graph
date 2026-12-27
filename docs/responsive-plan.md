# Responsive & consistent-navigation plan

Status: **all seven steps are done** (2026-12-26; what each one did is in `PROGRESS.md`). Accepted 2026-12-20, revised after an independent review; §5 decided the same day (step 1). Findings come from a doc
audit plus hands-on passes with synthetic data (`generate:synthetic-data --count 150
--stories 12`) at 390×844 (phone), 820×1180 (tablet) and 1920×1080 (wide desktop).

---

## 1. What the docs say today

| Where | Requirement | Reality |
|:--|:--|:--|
| SPEC §6.2.2 Sidebar | Icons **+ labels**; nav = Dashboard, People, Stories, Map, Assets, Import, Settings; status indicator (node count, hydration dot) at the bottom; collapsible | Always a 64 px icon rail, labels only in hover tooltips. Nav = Graph, Map, People, Stories, Assets + Search, Settings (Import is now a redirect). No status indicator. ASCII diagram is also stale. |
| SPEC §6.2.2 Responsive | ≥1280 full sidebar with labels; 768–1279 icon-only; <768 **hamburger overlay**, single-column pages | No labels at any width. On mobile a chevron toggles the rail, which **pushes** content (no overlay, no backdrop, no labels). |
| SPEC §6.12 "Sidebar Dirty Indicator" | "the sidebar is icon-only" | Contradicts §6.2.2. |
| SPEC §6.2.2 Top Bar | Breadcrumb trail, Cmd+K button, user avatar/logout | Page title + portal slot only. Search and sign-out live in the sidebar; §6.9.2 says the breadcrumb was removed. |
| SPEC §6.4 / §6.2.2 / §6.11 Command palette | Cmd+K / Ctrl+K and a top-bar search button (§6.4, §6.2.2); §6.11 says `/` | The spec contradicts itself. Code binds only `/` (`CommandPalette.tsx:78–94`) and the button is in the sidebar, so on a phone (no keyboard) search sits behind the nav toggle. |
| SPEC §6.3.2 StatusDot | Used in the sidebar and top bar | In neither. |
| SPEC §6.8.2 Settings | Authentication section with current user and logout button | Sign-out exists only in the sidebar. |
| SPEC §6.2 / client/README | Theme toggle "in the TopBar (or Settings)" / "the theme button in the top bar" (`client/README.md:58`) | Only in Settings → Appearance and the palette. README is wrong. |
| client/README.md:52 | `/import` is "GEDCOM import with SSE progress stream" | It is a redirect to Settings → Data. |
| SPEC §6.11 Mobile | TopBar action slot uses `flex-wrap`, bar grows via `min-h` | **Not implemented**: `TopBar` is fixed `h-14`, slot has no wrap. Spec describes behaviour the code doesn't have (a critical discrepancy under the project rules). |
| SPEC §6.5.1 Person detail | All three columns collapsible, collapsed state saved in Zustand; <1024 right panel → bottom sheet; <768 single column with tabs | None of it: always three resizable columns, not collapsible, nothing saved. |
| SPEC §6.7 Dashboard | Stats panel; mode toggle is a segmented control with icons + labels | To re-check in the rewrite; the toolbar-row design changes the mode switch anyway. |
| SPEC §6.7 Pedigree | Bottom sheet below **640 px**, 2+2 depth on mobile | 640 is compared to the **panel** width, not the viewport (`PedigreePanel.tsx:50,147`, `FamilyGraphPanel/index.tsx:1407`); FanChart uses it too (`FanChartPanel.tsx:157`). The spec reads as a viewport rule. |
| SPEC §6.9.2/6.9.3 Stories | Centered column, max 720 px | Body column is fine (`max-w-[720px]`), but the story header row doesn't wrap, so the page overflows phones (see §2, P0-5). |
| SPEC §6.10 Assets | "Fixed 3-column grid" | No responsive rule at all. |
| SPEC §6.16.5 | All pages must **function** at desktop/tablet/mobile | Not met (see §2). |
| SPEC §9.3 | "CUJ: Responsive Layout ✅ Complete" | `responsive-layout.test.ts` only checks the toggle exists. It gives false confidence. |
| CLAUDE.md | Pages render into shared `PageShell` for consistent layout | Only Assets and Story detail use `PageShell`; 4 pages (Graph, Map, People, Stories) portal into the TopBar directly; Person detail, Settings and Search use neither. |
| PROGRESS backlog | "Consistent header layout across people, assets, stories and dashboard"; "Top bar moves down on narrow windows; filter/sort buttons collapse"; "Move the second bar on story pages into the top bar" | Open; all three are the same root problem. |

**Not documented anywhere:** one canonical breakpoint set, a page-header/toolbar pattern,
touch rules (target size, no hover-only controls, 16 px inputs), dynamic viewport height and
safe areas, dialog behaviour on phones, content max-widths on wide screens, accessible names
for icon-only controls.

---

## 2. Hands-on assessment

### P0: blocks use on a phone

1. **Topbar controls are clipped off-screen on most pages.** The slot is ~215 px wide at
   390 px, but pages put 400–1000 px of controls in it. Off-screen (unreachable) controls:
   - Graph: Pedigree mode, Focal person, Find person, zoom buttons (4–6, depending on chart
     mode and whether a focal person is set)
   - Assets: Images/Documents/Unlinked filters, all sorts, **Upload** (9)
   - Stories: all sorts, **New Story** (5)
   - Map: Focal lineage, Focal person, Event type filter (3)
   - People: **New Person** (1)
   - Settings and Search: none.
2. **The app gets stuck scrolled sideways.** Tapping or focusing a clipped control scrolls the
   nearest `overflow-hidden` ancestor (measured: the root frame by 231–383 px on Graph; on the
   story editor, `PageShell`'s own wrapper by 153 px while the root stayed at 0). Part of the
   app is then off-screen with no gesture to scroll back. This alone makes the app feel
   "broken". `overflow: hidden` boxes are still scroll containers; any of the ~9 page-level
   `overflow-hidden` wrappers can get stuck this way.
3. **Person detail is unusable.** Three resizable columns at 390 px measured 85/194/109 px:
   relatives' names truncated to one letter, context tabs (Notebook, GEDCOM, History) cut off.
   At 820 px tablet: 166/377/211 px, GEDCOM and History still off-screen.
4. **People list loses the Name and Tags columns.** The row grid has fixed tracks
   (48 + 100 + 100 + 60 px plus 5 × 12 px gap = 368 px) in a 358 px row, so both `1fr` tracks
   go to 0 (measured cells 32/0/100/100/0/60).
5. **Story reader/editor overflow** to 448 / 543 px in a 390 px viewport. The story's own
   header row (back button, breadcrumb, Delete / Discard / **Save** / **Edit Story**) neither
   wraps nor shrinks: the breadcrumb has no `min-w-0` and the title keeps up to 260 px, so
   Edit Story (view) and Save, Discard (edit) are pushed off-screen.

### P1: works badly

6. Mobile nav: chevron instead of a menu, pushes content, icon-only with hover-only labels, no
   backdrop or tap-outside close. Nav links have no accessible name (icon only; the label is in
   a tooltip), so screen readers and `getByRole('link', { name })` can't find them.
7. Root uses `h-screen` (100vh): on iOS Safari the bottom (pagination, map time slider, dialog
   buttons) hides under the browser toolbar. No safe-area insets, and `client/index.html`'s
   viewport meta lacks `viewport-fit=cover`, without which `env(safe-area-inset-*)` is 0.
   The map event drawer uses `h-[40vh]` and the time slider `bottom-4` with no inset.
8. Inputs under 16 px make iOS zoom on focus. The base `Input` is already
   `text-base md:text-sm`, but pages override it: EventEditorDialog's text fields and textarea
   are `text-sm` (14 px); the command palette input and the story editor's title/date/place
   fields are 14–15 px.
9. Hover-only UI: `group-hover` reveal in 8 files (story/asset/timeline/relationship actions
   invisible on touch); PersonChip/graph hover cards with no tap equivalent.
10. Asset lightbox is side-by-side (image + fixed `w-72` metadata) even on phones.
11. Many tap targets under 32 px (8 on Stories, 8 on person detail).
12. Toasts sit bottom-right and will overlap the map time slider and sticky footers on phones.
13. The command palette dialog opens mid-screen, where the iOS keyboard covers it.

### P2: consistency and wide screens

14. Page header anatomy differs per page: Settings renders its own H1 under the topbar title;
    Search and Settings put nothing in the topbar; Story detail adds a second breadcrumb bar.
15. Content width is arbitrary at 1920 px: People table full-bleed, Stories ~half width,
    Settings narrow centered column.
16. Breakpoints used ad hoc (`sm`/`md`/`lg`, a 640 px panel-width rule in the charts,
    `innerWidth < 768` in JS).

### Where the problems live in the code

Line numbers as of commit `321edc4`.

| Problem | Location |
|:--|:--|
| App frame uses `h-screen` (100vh) and `overflow-hidden`, which can still be scrolled programmatically (P0-2, P1-7) | `client/src/routes/__root.tsx:20`, `main` at `:28` |
| `PageShell` wrapper is `overflow-hidden` too and gets stuck the same way (P0-2) | `client/src/shared/components/layout/PageShell.tsx:26` |
| Top bar is a fixed `h-14`; the page-action area (`flex-1 … min-w-0`) can't wrap (P0-1) | `client/src/shared/components/layout/TopBar.tsx:27` and the slot `div` below it |
| Pages portal controls straight into the top bar via `TopBarActions` instead of `PageShell` (P0-1, P2-14) | `features/dashboard/FamilyGraphPanel/index.tsx:1118–1243`, `features/map/MapView.tsx:361`, `features/people/PeopleListPage.tsx:99–114`, `features/stories/StoriesListPage.tsx:108–161`; Assets passes them through `PageShell`'s `topbar` prop |
| `PageShell` only offers a `topbar` portal + free-form `header` | `client/src/shared/components/layout/PageShell.tsx` |
| Mobile nav: the rail is `hidden md:flex` and pushes content (P1-6) | `client/src/shared/components/layout/Sidebar.tsx:36–39` (rail), `TopBar.tsx:29–41` (chevron toggle) |
| Width check in JS instead of a shared hook (P2-16) | `Sidebar.tsx:30` (`window.innerWidth < 768`) |
| Nav links without accessible names (P1-6) | `Sidebar.tsx:46–52` |
| Palette bound to `/` only; trigger in the sidebar (§1) | `client/src/features/search/CommandPalette.tsx:78–94` |
| Person page always renders three resizable panels, none collapsible (P0-3) | `client/src/features/people/PersonDetailPage.tsx:394–870` (`ResizablePanelGroup`, panels at `:396`, `:645`, `:672`) |
| People row grid `grid-cols-[48px_1fr_100px_100px_1fr_60px]` with `gap-3` (P0-4) | `client/src/features/people/PeopleListPage.tsx:123, 141, 181` |
| Story header row doesn't wrap; breadcrumb title `max-w-[260px]` (P0-5) | `client/src/features/stories/StoryDetailPage.tsx:618` (row), `:633` (title) |
| Event dialog overrides input font to `text-sm` (P1-8) | `client/src/features/people/components/EventEditorDialog.tsx:105, 507, 561, 575` (inputs), `:518` (textarea); base `shared/ui/input.tsx:11` is fine |
| Asset lightbox side-by-side at every width (P1-10) | `client/src/features/assets/components/AssetLightbox.tsx:174` (`flex … max-w-5xl h-[90vh]`), `:279` (`w-72` metadata panel) |
| Hover-only reveals (`group-hover`) (P1-9) | `StoriesListPage.tsx`, `StoryDetailPage.tsx`, `PersonTimeline.tsx`, `AssetsPage.tsx`, `PersonDetailPage.tsx`, `EventEditorDialog.tsx`, `RelationshipEditorDialog.tsx`, `AssetLightbox.tsx` |
| Toaster bottom-right on every width (P1-12) | `client/src/routes/__root.tsx:15` |
| Map drawer `h-[40vh]`; slider `bottom-4` without safe-area inset (P1-7) | `client/src/features/map/EventDrawer.tsx:76`, `features/map/TimeSlider.tsx` |
| Chart "mobile" rule measures panel width (§1) | `PedigreePanel.tsx:50, 147`, `FanChartPanel.tsx:157`, `FamilyGraphPanel/index.tsx:1407` |
| Viewport meta lacks `viewport-fit=cover` (P1-7) | `client/index.html` |
| Login page uses `min-h-screen` | `client/src/features/auth/LoginPage.tsx:20` |
| Responsive e2e test only checks the toggle exists | `tests/e2e/responsive-layout.test.ts` |

### How to reproduce

Never point this at a real data folder or at a running deployment.

1. Generate synthetic data outside the checkout:
   `npx tsx scripts/generateSyntheticData.ts --count 150 --stories 12 --seed 7 --output <tmp>/synth`
2. Backend on a spare port: `DATA_DIR=<tmp>/synth PORT=3100 npx tsx src/index.ts`
3. Frontend: `cd client && API_PORT=3100 npx vite --port 5180 --strictPort`
4. Open `http://localhost:5180` with a 390×844 viewport (DevTools device mode).
5. Off-screen controls: on each route, run in the console

   ```js
   const vw = innerWidth;
   [...document.querySelectorAll(
     'button, a, input, select, textarea, [role=tab], [role=button], [role=combobox], [role=switch]'
   )]
     .filter(e => !e.closest('[data-scroll-x]'))
     .filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > vw + 1 || b.left < -1); })
     .map(e => (e.getAttribute('aria-label') || e.textContent || e.placeholder || e.tagName).trim());
   ```

6. Sideways scroll: focus an off-screen control (e.g. Graph → Pedigree, or Save in the story
   editor), then run
   `[...document.querySelectorAll('*')].filter(e => e.scrollLeft > 0)`. Any result other than
   a container meant to scroll sideways is the bug.

---

## 3. Target design (to write into the spec first)

**Breakpoints** (one set, named in the spec and a `useBreakpoint()` hook):
mobile `<768` (`md`), tablet `768–1279`, desktop `≥1280` (`xl`). Rules about the space a
component has (the chart "compact" mode) stay container-based and are named as such, not
mixed up with viewport breakpoints (see §5).

**App shell**
- Root `h-dvh` with safe-area padding; add `viewport-fit=cover` to `client/index.html`'s
  viewport meta so `env(safe-area-inset-*)` takes effect.
- **No sideways overflow anywhere**, enforced two ways: remove the overflow itself (toolbar
  row, story header, grids), and use `overflow: clip` instead of `overflow: hidden` on the
  root (`__root.tsx:20`), `main` (`:28`), `PageShell` (`PageShell.tsx:26`) and other
  page-level wrappers. A clip box is not a scroll container, so focus can't scroll it. Only
  clip where both axes clip: `overflow-x-clip` with `overflow-y-auto` computes to
  hidden/auto, which can be scrolled again.
- **Mobile:** hamburger opens a left `Sheet` drawer with icon + label rows (nav, Search,
  Settings, sign in/out, theme), backdrop, closes on navigate/Escape/tap-outside.
- **Tablet:** icon rail with tooltips, plus `aria-label` on every link.
- **Desktop:** rail expands to icons + labels (collapsible, persisted in `uiStore`), matching
  §6.2.2.
- **Search:** a search button in the top bar at every width. Hotkey: see §5.
- **Toasts:** top-center on mobile (or offset by the safe area and any bottom-docked bar).

**Page anatomy** (every route uses `PageShell`; `TopBarActions` and the `topbar` prop are
removed at the end of step 2b so no page can portal around the API):

```
PageShell
  title            → TopBar title (single source; Settings drops its H1)
  back?            → optional back link (story / person), replaces in-page breadcrumb bars
  primaryAction    → one button, always visible (New Person, New Story, Upload, Save…);
                     icon-only on mobile
  secondaryActions → e.g. Delete / Discard next to Save; in a "⋯" menu on mobile
  toolbar          → search, filters, sorts, mode switches
  maxWidth         → 'reading' (720) | 'content' (~1400) | 'full' (canvases, tables)
```

- `≥md`: toolbar renders inline in the TopBar and is allowed to **wrap** (`min-h-14`,
  `flex-wrap`), as §6.11 already claims.
- `<md`: toolbar renders as a **second row below the TopBar**: search full width, then a
  horizontally scrollable chip row for filters/sorts (scroll stays inside that row). Rarely
  used controls go into a "⋯" menu.
- Every container meant to scroll sideways (the chip row, tab lists such as the person
  page's in step 3, the story filmstrip) is marked `data-scroll-x`, so the tests allow it.

**Touch rules:** targets ≥44 px on coarse pointers (`pointer-coarse:` variant); no control
that only appears on hover (show always on `hover:none`); hover cards open on tap or are
skipped in favour of navigation; every input ≥16 px on mobile (use the base `Input`'s
`text-base md:text-sm`, no `text-sm` overrides); dialogs become full-height bottom sheets
below `md`, with `max-h-dvh`; the command palette anchors to the top on mobile so the
keyboard doesn't cover it.

---

## 4. Work plan (one PR per step, TDD per CLAUDE.md)

1. **Spec + failing tests.** Rewrite §6.2.2 (sidebar, top bar, page anatomy, breakpoints,
   touch rules, status indicator), fix §6.3.2/§6.4/§6.5.1/§6.7/§6.8.2/§6.10/§6.11/§6.12, the
   §9.3 claim, `client/README.md:58` (theme) and `client/README.md:52` (`/import`). Test suite:
   - New `tests/e2e/responsive.test.ts` (`.test.ts`: in this repo `.spec.ts` is used by the
     snapshot/perf harnesses that `testIgnore` excludes).
   - `playwright.config.ts` defines no projects today, so add three: a default `desktop`
     project that keeps running the whole current suite (and `responsive.test.ts` at
     1920×1080, the width the wide-screen findings and step 7's `maxWidth` work are about), plus `mobile` (390×844, `isMobile`,
     `hasTouch`) and `tablet` (820×1180) projects with
     `testMatch: /responsive\.test\.ts/`, so the rest of the suite isn't run three times.
     Chromium, the only browser installed (CI too), supports both `isMobile` and `hasTouch`.
   - For every route: wait for fixture content that no other test
     changes (the e2e backend runs on `tests/fixtures/e2e-data`, copied from
     `tests/fixtures/data` and edited by other tests as the suite runs), never a timeout. No
     interactive element outside the viewport horizontally (same selector as the repro step,
     excluding anything inside `[data-scroll-x]`, whose chips are off-screen by design). Then
     `locator.focus()` each control and assert **no element** has `scrollLeft > 0` except
     those marked `data-scroll-x`, and `scrollWidth <= clientWidth` on every
     `overflow-hidden`/`clip` ancestor. Use `focus()`, not `click()`: `click()` scrolls the
     element into view first, which is exactly the bug, so it would hide it. The primary
     action must be visible and clickable.
   - Login page: the :5173/:3000 pair has no logins, so it never shows the login page. Check
     it against the :3001 production build with a login (as `self-hosted-login.test.ts`
     does with `test.use({ baseURL: 'http://localhost:3001' })`), at each width.
   - Hydration overlay: the fixture finishes loading before the page does, and once loading
     is done `HydrationProgress` renders nothing, so a real-backend check would be flaky
     (rule 6). Fake the loading state with `page.route` on `/api/system/status` and the
     hydration stream, then check the overlay at each width.
   - Pages are marked `test.fixme` until their step lands; each step's PR removes its own
     `fixme` lines, so a PR that doesn't is visibly incomplete.
   - Note: the e2e backend uses port 3000 with `reuseExistingServer: false`. Anyone running
     `npm run test:e2e` on a machine where something else (e.g. a Docker deployment) holds
     :3000 must stop it first.
2. **Shell**, in two PRs:
   - **2a. Frame and nav:** `h-dvh`; `overflow-clip` instead of `overflow-hidden` on the
     root, `main`, `PageShell` and every other page-level or canvas wrapper (e.g.
     `FamilyGraphPanel/index.tsx:1246`, `FanChartPanel.tsx:469`, `PedigreePanel.tsx:456`;
     find the rest with `rg overflow-hidden client/src`, skipping dialogs and cards),
     `viewport-fit=cover` + safe areas, mobile Sheet nav with labels, desktop labelled rail,
     `aria-label`s, top-bar search button, `useBreakpoint()`, toast position. Replace
     `responsive-layout.test.ts` (its chevron and `a[href="/people"]` assumptions break with
     the Sheet). Closes P0-2, P1-6, P1-7 (shell part), P1-12.
   - **2b. Page anatomy:** new `PageShell` API (title, back, primary/secondary actions,
     toolbar row, maxWidth); migrate Graph, Map, People, Person, Stories, Story, Assets,
     Search, Settings; remove `TopBarActions` and the `topbar` prop. The story header row
     moves into `PageShell` here (`back`, `primaryAction` Edit/Save, `secondaryActions`
     Delete/Discard), and the story filmstrip gets `data-scroll-x`. Closes P0-1, P0-5, P2-14.
3. **Person detail.** `<md`: single column with tabs (Profile · Timeline · Media · Notebook ·
   More); `md–xl`: identity + timeline, context in a bottom sheet/drawer; `≥xl`: today's
   three resizable panels, now collapsible with state saved in `uiStore` (§6.5.1).
   Scrollable tab lists. Closes P0-3.
4. **Lists.** People: card rows on mobile, drop Tags/#Events columns on tablet, replace the
   fixed grid tracks so Name never collapses. Assets: 2/3/4–6 column grid by width. Closes
   P0-4.
5. **Editors and dialogs.** Sticky footer for the story editor's Save/Discard on mobile
   (the actions themselves move in 2b);
   check the Crepe toolbar and `@mention` popup on touch; full-screen dialog variant; asset
   lightbox stacks vertically; **every** input ≥16 px on mobile (drop the `text-sm`
   overrides in EventEditorDialog, the story editor fields and the palette input); palette
   anchored to the top on mobile. Closes P1-8, P1-10, P1-13.
6. **Graph and Map.** Mode switch and pickers into the toolbar row; collapsible legend;
   apply the decided chart "compact" rule (§5); verify pinch/pan on force, fan and pedigree;
   map drawer to `dvh` with safe-area insets, time slider offset by the safe area.
7. **Touch and wide-screen polish.** Replace `group-hover` reveals, tap behaviour for hover
   cards, 44 px targets, per-page `maxWidth`. Mobile visual checks go in the main e2e config,
   which starts its own backend on the e2e fixture data. **Not** in
   `playwright.config.snapshots.ts`: it starts no servers and expects a backend on :3000
   via `npm start`, which reads `.env` and can point at real family data, so committed
   snapshot PNGs could contain real names (CLAUDE.md rule 8); it also never runs in CI.
   Closes P1-9, P1-11, P2-15.

Each PR updates PROGRESS.md, and the responsive suite runs in `npm run test:e2e` from step 1
on.

---

## 5. Decisions (decided 2026-12-20: every recommendation below was taken)

- **Desktop sidebar:** add labels at ≥1280 (spec §6.2.2), or keep icon-only and change the
  spec (§6.12)? Recommendation: labels, collapsible.
- **Mobile toolbar:** second row with scrollable chips (recommended) or collapse all filters
  into one "Filters" sheet?
- **Editing on phones:** full parity (story editor, relationship editor, bulk upload) or
  read-first with editing "works but not optimised"? Recommendation: full parity for event,
  person and story edits; bulk upload and GEDCOM import can stay desktop-first.
- **Search on phones and the hotkey:** top-bar search button at every width (recommended);
  hotkey `/`, Cmd+K, or both (recommended: both). The spec is fixed either way.
- **Chart compact mode:** is the 640 px rule about the panel the chart has (keep it
  container-based, rename it in the spec; recommended, since side panels narrow the canvas)
  or about the device (switch to `md`)?
- **Sign-out on phones:** in the nav drawer only, or also in Settings as §6.8.2 says?
  Recommendation: both, and update §6.8.2 to match.
