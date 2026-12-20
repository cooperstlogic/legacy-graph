# Responsive & consistent-navigation plan

Status: proposal (2026-12-20). Findings come from a doc audit plus a hands-on pass with
synthetic data (`generate:synthetic-data --count 150 --stories 12`) at 390×844 (phone),
820×1180 (tablet) and 1920×1080 (wide desktop).

---

## 1. What the docs say today

| Where | Requirement | Reality |
|:--|:--|:--|
| SPEC §6.2.2 Sidebar | Icons **+ labels**; nav = Dashboard, People, Stories, Map, Assets, Import, Settings; collapsible | Always a 64 px icon rail, labels only in hover tooltips. Nav = Graph, Map, People, Stories, Assets + Search, Settings (Import is now a redirect). ASCII diagram is also stale. |
| SPEC §6.2.2 Responsive | ≥1280 full sidebar with labels; 768–1279 icon-only; <768 **hamburger overlay**, single-column pages | No labels at any width. On mobile a chevron toggles the rail, which **pushes** content (no overlay, no backdrop, no labels). |
| SPEC §6.12 "Sidebar Dirty Indicator" | "the sidebar is icon-only" | Contradicts §6.2.2. |
| SPEC §6.2.2 Top Bar | Breadcrumb trail, Cmd+K button, user avatar/logout | Page title + portal slot only. Search and sign-out live in the sidebar; §6.9.2 says the breadcrumb was removed. |
| SPEC §6.2 / client/README | Theme toggle "in the TopBar (or Settings)" / "the theme button in the top bar" | Only in Settings → Appearance and the palette. README is wrong. |
| SPEC §6.11 Mobile | TopBar action slot uses `flex-wrap`, bar grows via `min-h` | **Not implemented**: `TopBar` is fixed `h-14`, slot has no wrap. Spec describes behaviour the code doesn't have (a critical discrepancy under the project rules). |
| SPEC §6.5.1 Person detail | <1024 right panel → bottom sheet; <768 single column with tabs | Not implemented: always three resizable columns. |
| SPEC §6.7 Pedigree | Bottom sheet below **640 px**, 2+2 depth on mobile | Uses a different breakpoint (640) from the rest of the app (768). |
| SPEC §6.9.2/6.9.3 Stories | Centered column, max 720 px | Body column is fine (`max-w-[720px]`), but the story header row doesn't wrap, so the page overflows phones (see §2, P0-5). |
| SPEC §6.10 Assets | "Fixed 3-column grid" | No responsive rule at all. |
| SPEC §6.16.5 | All pages must **function** at desktop/tablet/mobile | Not met (see §2). |
| SPEC §9.3 | "CUJ: Responsive Layout ✅ Complete" | `responsive-layout.test.ts` only checks the toggle exists. It gives false confidence. |
| CLAUDE.md | Pages render into shared `PageShell` for consistent layout | Only Assets and Story detail use `PageShell`; 5 pages portal into the TopBar directly; Settings and Search use neither. |
| PROGRESS backlog | "Consistent header layout across people, assets, stories and dashboard"; "Top bar moves down on narrow windows; filter/sort buttons collapse"; "Move the second bar on story pages into the top bar" | Open; all three are the same root problem. |

**Not documented anywhere:** one canonical breakpoint set, a page-header/toolbar pattern,
touch rules (target size, no hover-only controls, 16 px inputs), dynamic viewport height and
safe areas, dialog behaviour on phones, content max-widths on wide screens.

---

## 2. Hands-on assessment

### P0: blocks use on a phone

1. **Topbar controls are clipped off-screen on almost every page.** The slot is ~215 px wide
   at 390 px, but pages put 400–1000 px of controls in it. Off-screen (unreachable) controls:
   - Graph: Pedigree mode, Focal person, Find person, zoom buttons (6)
   - Assets: Images/Documents/Unlinked filters, all sorts, **Upload** (9)
   - Stories: all sorts, **New Story** (5)
   - Map: Focal lineage, Focal person, Event type filter (3)
   - People: **New Person**
   - Story view: **Edit Story**; story edit: **Save, Discard**
2. **The app gets stuck scrolled sideways.** Tapping or focusing a clipped control scrolls the
   root `overflow-hidden` frame (`scrollLeft` measured at 231 px). Half the app is then
   off-screen with no gesture to scroll back. This alone makes the app feel "broken".
3. **Person detail is unusable.** Three resizable columns at 390 px: identity column ~85 px,
   relatives' names truncated to one letter, context tabs (Notebook, GEDCOM, History) cut
   off. Also clipped at 820 px tablet.
4. **People list loses the Name column** (computed width 0) and overflows horizontally.
5. **Story reader/editor overflow** to 448 / 543 px in a 390 px viewport. The header row
   (back button, breadcrumb, Delete/Discard/Save/Edit) neither wraps nor shrinks: the breadcrumb
   has no `min-w-0` and the title keeps up to 260 px, pushing the buttons off-screen.

### P1: works badly

6. Mobile nav: chevron instead of a menu, pushes content, icon-only with hover-only labels, no
   backdrop or tap-outside close.
7. Root uses `h-screen` (100vh): on iOS Safari the bottom (pagination, map time slider, dialog
   buttons) hides under the browser toolbar. No safe-area insets.
8. 5 of 6 inputs in the Event dialog are <16 px font, so iOS zooms the page on focus.
9. Hover-only UI: `group-hover` reveal in 8 files (story/asset/timeline/relationship actions
   invisible on touch); PersonChip/graph hover cards with no tap equivalent.
10. Asset lightbox is side-by-side (image + fixed `w-72` metadata) even on phones.
11. Many tap targets under 32 px (8 on Stories, 8 on person detail).

### P2: consistency and wide screens

12. Page header anatomy differs per page: Settings renders its own H1 under the topbar title;
    Search and Settings put nothing in the topbar; Story detail adds a second breadcrumb bar.
13. Content width is arbitrary at 1920 px: People table full-bleed, Stories ~half width,
    Settings narrow centered column.
14. Breakpoints used ad hoc (`sm`/`md`/`lg`, 640 for pedigree, `innerWidth < 768` in JS).

### Where the problems live in the code

Line numbers as of commit `321edc4`.

| Problem | Location |
|:--|:--|
| App frame uses `h-screen` (100vh) and `overflow-hidden`, which can still be scrolled programmatically (P0-2, P1-7) | `client/src/routes/__root.tsx:20`, `main` at `:28` |
| Top bar is a fixed `h-14`; the page-action area (`flex-1 … min-w-0`) can't wrap (P0-1) | `client/src/shared/components/layout/TopBar.tsx:27` and the slot `div` below it |
| Pages portal controls straight into the top bar via `TopBarActions` instead of `PageShell` (P0-1, P2-12) | `features/dashboard/FamilyGraphPanel/index.tsx:1118–1243`, `features/map/MapView.tsx:361`, `features/people/PeopleListPage.tsx:99–114`, `features/stories/StoriesListPage.tsx:108–161`; Assets passes them through `PageShell`'s `topbar` prop |
| `PageShell` only offers a `topbar` portal + free-form `header` | `client/src/shared/components/layout/PageShell.tsx` |
| Mobile nav: icon-only rail, `hidden md:flex` toggle that pushes content; labels only in tooltips; width check via `window.innerWidth < 768` (P1-6, P2-14) | `client/src/shared/components/layout/Sidebar.tsx:29–38` |
| Person page always renders three resizable panels (P0-3) | `client/src/features/people/PersonDetailPage.tsx:394–870` (`ResizablePanelGroup`, panels at `:396`, `:645`, `:672`) |
| People table Name column collapses (P0-4) | `client/src/features/people/PeopleListPage.tsx` (row grid; name cell `font-medium text-sm truncate` measured 0 px wide) |
| Story header row doesn't wrap; breadcrumb title `max-w-[260px]` (P0-5) | `client/src/features/stories/StoryDetailPage.tsx:618` (row), `:633` (title) |
| Asset lightbox side-by-side at every width (P1-10) | `client/src/features/assets/components/AssetLightbox.tsx:174` (`flex … max-w-5xl h-[90vh]`), `:279` (`w-72` metadata panel) |
| Hover-only reveals (`group-hover`) (P1-9) | `StoriesListPage.tsx`, `StoryDetailPage.tsx`, `PersonTimeline.tsx`, `AssetsPage.tsx`, `PersonDetailPage.tsx`, `EventEditorDialog.tsx`, `RelationshipEditorDialog.tsx`, `AssetLightbox.tsx` |
| Responsive e2e test only checks the toggle exists | `tests/e2e/responsive-layout.test.ts` |

### How to reproduce

Never point this at a real data folder or at a running deployment.

1. Generate synthetic data outside the checkout:
   `npx tsx scripts/generateSyntheticData.ts --count 150 --stories 12 --seed 7 --output <tmp>/synth`
2. Backend on a spare port: `DATA_DIR=<tmp>/synth PORT=3100 npx tsx src/index.ts`
3. Frontend: `cd client && API_PORT=3100 npx vite --port 5180 --strictPort`
4. Open `http://localhost:5180` with a 390×844 viewport (DevTools device mode).
5. Off-screen controls and sideways scroll: on each route, run in the console

   ```js
   const vw = innerWidth;
   [...document.querySelectorAll('button, a, input, [role=tab]')]
     .filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > vw + 1 || b.left < -1); })
     .map(e => (e.getAttribute('aria-label') || e.textContent || e.placeholder || e.tagName).trim());
   ```

   Then tap an off-screen control (e.g. Graph → Pedigree) and check
   `[...document.querySelectorAll('*')].filter(e => e.scrollLeft > 0)`: the root frame reports
   a non-zero `scrollLeft`.

---

## 3. Target design (to write into the spec first)

**Breakpoints** (one set, named in the spec and a `useBreakpoint()` hook):
mobile `<768` (`md`), tablet `768–1279`, desktop `≥1280` (`xl`).

**App shell**
- Root `h-dvh`, `overflow: clip` (can't be scrolled programmatically → fixes P0-2),
  `env(safe-area-inset-*)` padding.
- **Mobile:** hamburger opens a left `Sheet` drawer with icon + label rows (nav, Search,
  Settings, sign in/out, theme), backdrop, closes on navigate/Escape/tap-outside.
- **Tablet:** icon rail with tooltips (today's behaviour).
- **Desktop:** rail expands to icons + labels (collapsible, persisted in `uiStore`), matching
  §6.2.2.

**Page anatomy** (every route uses `PageShell`; `TopBarActions` stops being used directly):

```
PageShell
  title         → TopBar title (single source; Settings drops its H1)
  back?         → optional back link (story / person), replaces in-page breadcrumb bars
  primaryAction → one button, always visible (New Person, New Story, Upload, Save…);
                  icon-only on mobile
  toolbar       → search, filters, sorts, mode switches
  maxWidth      → 'reading' (720) | 'content' (~1400) | 'full' (canvases, tables)
```

- `≥md`: toolbar renders inline in the TopBar and is allowed to **wrap** (`min-h-14`,
  `flex-wrap`), as §6.11 already claims.
- `<md`: toolbar renders as a **second row below the TopBar**: search full width, then a
  horizontally scrollable chip row for filters/sorts (scroll stays inside that row). Rarely
  used controls go into a "⋯" menu.

**Touch rules:** targets ≥44 px on coarse pointers (`pointer-coarse:` variant); no control
that only appears on hover (show always on `hover:none`); hover cards open on tap or are
skipped in favour of navigation; inputs `text-base md:text-sm`; dialogs become full-height
bottom sheets below `md`, with `max-h-dvh`.

---

## 4. Work plan (one PR per step, TDD per CLAUDE.md)

1. **Spec + failing tests.** Rewrite §6.2.2 (sidebar, top bar, page anatomy, breakpoints,
   touch rules), fix §6.12/§6.11/§6.5.1/§6.7/§6.10, correct client/README theme note and the
   §9.3 claim. Add Playwright `mobile` (390×844, `isMobile`, `hasTouch`) and `tablet` projects
   and a `responsive.spec.ts` that, for every route: no interactive element outside the
   viewport horizontally; root and document `scrollLeft === 0` after focusing every control;
   no horizontal overflow; the primary action is visible and clickable. These fail today.
2. **Shell.** `h-dvh` + `overflow-clip` + safe areas; mobile Sheet nav with labels; desktop
   labelled rail; `useBreakpoint()`; new `PageShell` API with toolbar row. Migrate all pages
   (Graph, Map, People, Person, Stories, Story, Assets, Search, Settings). Closes P0-1, P0-2,
   P1-6, P1-7, P2-12.
3. **Person detail.** `<md`: single column with tabs (Profile · Timeline · Media · Notebook ·
   More); `md–xl`: identity + timeline, context in a bottom sheet/drawer; `≥xl`: today's
   three resizable panels. Scrollable tab lists. Closes P0-3.
4. **Lists.** People: card rows on mobile, drop Tags/#Events columns on tablet, fix Name
   width. Assets: 2/3/4–6 column grid by width. Stories: story header row wraps/shrinks (back link via `PageShell`).
   Closes P0-4, P0-5.
5. **Editors and dialogs.** Story edit Save/Discard as primary action + sticky footer on
   mobile; check the Crepe toolbar and `@mention` popup on touch; full-screen dialog variant;
   asset lightbox stacks vertically; 16 px inputs. Closes P1-8, P1-10.
6. **Graph and Map.** Mode switch and pickers into the toolbar row; collapsible legend;
   align Pedigree's 640 px rule to `md`; verify pinch/pan on force, fan and pedigree; verify
   map drawer and slider with the new shell.
7. **Touch and wide-screen polish.** Replace `group-hover` reveals, tap behaviour for hover
   cards, 44 px targets, per-page `maxWidth`. Add mobile snapshots to
   `playwright.config.snapshots.ts` (synthetic data only).

Each PR updates PROGRESS.md, and the responsive suite runs in `npm run test:e2e` from step 1
on (marked `fixme` per page until its step lands, so the suite stays green and nothing is
flaky).

---

## 5. Decisions needed

- **Desktop sidebar:** add labels at ≥1280 (spec §6.2.2), or keep icon-only and change the
  spec (§6.12)? Recommendation: labels, collapsible.
- **Mobile toolbar:** second row with scrollable chips (recommended) or collapse all filters
  into one "Filters" sheet?
- **Editing on phones:** full parity (story editor, relationship editor, bulk upload) or
  read-first with editing "works but not optimised"? Recommendation: full parity for event,
  person and story edits; bulk upload and GEDCOM import can stay desktop-first.
