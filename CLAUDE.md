# LegacyGraph — Developer Guide

Self-hosted genealogy platform. File-system-first, Git-versioned, in-memory graph runtime.

- `SPECIFICATION.md` — full technical spec (authoritative)
- `PROGRESS.md` — implementation status and remaining work

---

## Commands

```bash
# Testing
npm test              # Vitest (excludes tests/e2e)
npm run test:e2e      # Playwright (stop dev backend first — e2e starts its own on :3000, plus a production build with login on :3001)

# Backend
npm run build         # tsc --noEmit (type-check only)
npm run lint          # ESLint
npm start             # tsx --env-file=.env src/index.ts

# Frontend
cd client
npm run dev           # Vite dev server (proxies /api → localhost:3000)
npm run build         # Production build → client/dist/
npm run lint          # Frontend lint

# GeoNames DB (offline geocoding)
npm run geonames:build    # Downloads ~580 MB, builds ~/.legacy-graph/geonames.db (~900 MB)

# Synthetic data
npm run generate:synthetic-data

# Logins (_meta/auth.yaml)
npm run auth:add-user -- <username> [--role admin|editor|viewer]

# Self-hosting (Docker; settings in .env, see .env.example)
docker compose build && docker compose up -d
docker compose run --rm legacy-graph npm run auth:add-user -- <username>

# Kill stale backend
lsof -ti :3000 | xargs kill
```

---

## Rules

1. **TDD is mandatory** — write a failing test before implementation code.
2. **Spec-first** — `SPECIFICATION.md` is authoritative. Spec/code discrepancies are critical bugs.
3. **Track progress** — update `PROGRESS.md` after completing or starting work.
4. **Use playwright-cli skill** for e2e test development.
5. **Pre-PR checks** — all must pass with zero errors: `npm test`, `npm run test:e2e`, `npm run lint`, `cd client && npm run lint`.
6. **No flakey tests** - if you find that a test is flakey, even if it is unrelated to current changes, do not tolerate this. Find the root cause of all flakey tests.
7. **After a merge** — once a PR is merged, switch to `main` and pull (`git checkout main && git pull`), then delete branches that are no longer needed: the merged branch locally and on the remote, and any other local branch whose work is already in `main` (`git branch --merged main`). Never delete `main` or a branch with unmerged work.
8. **No personal data in this public repo** — this repository is public; the family data it serves is private. Never commit, push, or paste into a PR, issue, commit message or doc: real people, places, photos, stories, GEDCOM exports, `_meta/auth.yaml`, `.env` contents or tokens, `geonames.db`, hostnames of a real deployment, or screenshots showing real names. The data folder (`DATA_DIR`, e.g. `~/family-data`) must live outside this checkout. Tests, fixtures, docs and bug reports use **synthetic data only** (`npm run generate:synthetic-data`, or invented names). Deployment-specific notes go in the untracked `CLAUDE.local.md`. Before every commit, check `git diff --cached --name-only` for data paths (`people/`, `stories/`, `assets/`, `_meta/`, `*.ged`).
9. **Independent review before every merge** — never merge a PR on the author session's say-so. Start a **new session** (fresh context, not a fork of the authoring session) to review the PR independently, with no knowledge of the author's reasoning. Repeat review rounds until a round has no findings worth acting on. **Fix every issue found**: don't defer, skip or "note for later" a finding that is worth acting on. After the last fix, re-review the new changes. Only then, with **CI green on the latest commit**, merge; wait for CI to finish and never merge on pending or failing checks. Then follow rule 7.

---

## Architecture

**Dual-Head Pattern:**
- **Persistence**: File system — `people/*.yaml`, `stories/*.md`, `assets/*`, `_meta/*.yaml`. Git-versioned.
- **Runtime**: Fastify + Graphology in-memory multigraph. Worker thread hydration on boot, hot-patching via `@parcel/watcher`. 503 during hydration.
- **Serving**: In development Vite serves the client and proxies `/api`. Self-hosted (`CLIENT_DIST`, Docker), the backend serves the built client too. Listening beyond localhost requires a login (`_meta/auth.yaml`).

**Key backend modules** (`src/core/`): `GraphEngine` (graph + hydration + watcher), `BootLoader` (YAML parse + Zod validate), `GraphLogic` (computed relationships), `SearchService` (FlexSearch), `TimelineSlicer`, `TransactionManager` (debounced git commits via isomorphic-git), `GeocodingService` + `GeonamesDb` (forward + reverse geocoding).

**Frontend stack**: React 19, Vite 7, TypeScript 6, TanStack Router + Query, Zustand, shadcn/ui (Radix + Tailwind v4), Lucide icons, Sonner toasts, `@tanstack/react-virtual`, `react-resizable-panels`, `react-force-graph-2d`, Milkdown Crepe (WYSIWYG editor).

---

## Data Model

**Person** (`people/[id].yaml`): Schema `"5.1"` (legacy `"5.0"` files are auto-upgraded on read). ID format: `N_[first]-[last]-[birthyear]-[place]-[nanoid8]`. Only `relationships.parents[]` is stored — spouses, children, siblings are computed at runtime (`_computed`).

**Events**: 16 types (`birth`, `death`, `marriage`, `divorce`, `engagement`, `residence`, `census`, `occupation`, `education`, `military_service`, `immigration`, `emigration`, `adoption`, `baptism`, `burial`, `generic`). All support `location` (Place object or bare string, auto-coerced). Point-in-time dates use `date`/`sort_date`; spans (residence, occupation, military service, …) optionally populate `end_date`/`sort_end_date`. Spouse logic: Henry VIII Algorithm (replay marriage/divorce events by sort_date).

**Stories** (`stories/*.md`): Markdown with YAML frontmatter. `@N_xxx` mentions create graph edges.

**Assets**: Single source of truth is `person.assets[]`. No `tagged_people` in asset metadata.

**Graph edges**: `child_of` (Person → Parent), `mentions` (Story → Person).

---

## Project Structure

```
src/
  core/          GraphEngine, BootLoader, GraphLogic, SearchService,
                 TimelineSlicer, TransactionManager, GeocodingService,
                 GeonamesDb, Thumbnailer, StoryLoader, gedcom/
  api/routes/    people, stories, assets, search, system, auth, gedcom
  api/           peopleSort (GET /api/people sorts), session, versioning, saveUpload
  schemas/       PersonSchema, EventSchema, StorySchema, AssetSchema,
                 PlaceSchema, AuthSchema
  server.ts      Fastify setup (~95 lines)

tests/
  api/           Server, Auth, HydrationStream, MediaDelivery, Stories
  core/          All core modules + gedcom/
  schemas/       All schemas
  e2e/           Playwright CUJ tests

client/src/
  routes/        TanStack file-based. Thin route files that re-export
                 from features/: index, people/, stories/, assets,
                 search, import, settings. Route-level data loading
                 and layout composition only.
  features/      Feature-scoped pages, components, and state. Every
                 page renders through shared PageShell (title, back,
                 primary/secondary actions, search, toolbar, maxWidth),
                 which owns the top bar's content and the phone's
                 action footer (SPEC §6.2.2).
    auth/        LoginPage, AuthGate (session check, 401 → login)
    assets/      AssetsPage, assetGrid (columns by width) +
                 components/ (AssetLightbox,
                 AssetPickerDialog, AssetSearchBar, BulkUploadDialog)
    dashboard/   FamilyGraphPanel/ (force graph), FanChartPanel,
                 PedigreePanel, pedigreeLayout, panZoom and usePanZoom
                 (moving and zooming, compact width), ChartLegend,
                 dashboardState, useDashboardState
    people/      PeopleListPage, peopleList (sorts and columns by
                 width), PersonDetailPage, eventTypeConfig,
                 personPanels (desktop column layout rules),
                 eventForm (event editor fields, and saves while open),
                 components/ (CreatePersonDialog, EventEditorDialog,
                 RelationshipEditorDialog, RelationshipSection,
                 AvatarCropDialog, PersonPanels (layout per width),
                 PersonTimeline, NotebookPane, PersonHistoryTab)
    search/      SearchPage, CommandPalette
    settings/    SettingsPage, BatchGeocodePanel, geocodeStore
    stories/     StoriesListPage, StoryDetailPage, storyText (is a copy
                 of a story the user's own save?)
  shared/        Cross-feature primitives (no feature dependencies).
    api/         client, hooks, people/stories type modules
    components/  Reusable components: ActionMenu ("⋯" menus), CardActions
                 (photo cards' buttons and menu), PersonChip, PersonHoverCard,
                 PersonPreviewCard, PersonSearchCombobox,
                 PlaceSearchCombobox, Suggestions (the list under a
                 field, SPEC §6.3.3), SearchBar, CustomAvatar,
                 HydrationProgress, ErrorFallback, GlobalNotFound,
                 StatusDot, MilkdownEditor/ (editor, @mention list), SmartDateInput, and
                 layout/ (Sidebar, MobileNav, NavItems, TopBar, PageShell,
                 TopBarSlot: private to TopBar and PageShell)
    lib/         assets, avatarCrop, breakpoint (useBreakpoint), cn,
                 keyboardInset (on-screen keyboard's height),
                 scrollReveal (fields and dropdowns kept in view),
                 keptState (a list's filters on coming back), mapCamera,
                 names, navStatus, navTrail (where back links
                 lead), places, sexColors, useContentWidth,
                 virtualRows (virtualized lists whose layout changes
                 with the width)
    store/       uiStore (Zustand, app-wide UI state), notebookSaves
                 (notebook text being saved or left by a failed save)
    ui/          shadcn/ui primitives (button, dialog, input, …);
                 dialogLayout (sheets on phones, centered from md),
                 wrapping-input (one line of text that wraps)
```

---

## GeoNames Database

Offline SQLite DB for place search and reverse geocoding. Built via `npm run geonames:build`.

- `GeonamesDb` — FTS5 forward search + spatial index reverse geocoding
- `GeocodingService` — high-level service with in-memory + disk cache (`_meta/.geocode-cache.json`)
- Asset uploads auto-reverse-geocode EXIF GPS via `reverseGeocodeExifGps()` in `src/core/assetMetaUtils.ts`
- DB path: `GEONAMES_DB` env var or `~/.legacy-graph/geonames.db`. Gracefully degrades if missing.
- Schema version `2.1` tracked in `db_meta.version`. Rebuild after schema changes.
