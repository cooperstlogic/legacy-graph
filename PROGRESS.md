# LegacyGraph: Remaining Work

> See `SPECIFICATION.md` for the full technical spec.

---

## Completed Phases

| Phase | Description |
|:------|:------------|
| 1–2 | Core Logic: Schemas, GraphEngine, BootLoader, GraphLogic, StoryLoader, TransactionManager, DateParser, HotPatch, Watcher |
| 3.1–3.15 | Search (FlexSearch), GEDCOM Import/Export, Media (Sharp thumbnails), API Server & Auth, Backend Optimizations (worker hydration, tiered cache, slim nodes, search persistence, write dedup), Human-Readable IDs, Fuzzy Date Parsing, Asset Deletion, Place/Geo-tagging (GeoNames DB, forward+reverse geocoding, PlaceSearchCombobox) |
| 4.1–4.22 | Frontend Foundation: App shell, Hydration overlay, Command Palette, People Browse, Person Detail (Holy Grail 3-column), Event & Relationship Editors, Import, Settings, Search Results, SmartDateInput, Notebook, Timeline improvements, Dark/Light mode, Server-side search, E2E tests (Playwright) |
| 4.9 | Dashboard Force Graph: `react-force-graph-2d` with Y-gravity, sex-colored nodes, spouse/parent edges, `GET /api/graph` |
| 5.1 | Stories System: Full CRUD, Milkdown Crepe WYSIWYG, @mention chips, auto-save, story feed with filter/sort |
| 5.4–5.4c | Asset System: Single source of truth (`person.assets[]`), gallery with search/filter/sort, AssetDetailModal, bulk upload with EXIF, PersonSearchCombobox, AssetPickerDialog |
| 5.5 | Dashboard Viz Modes: Fan Chart (360 SVG, Ahnentafel, lineage colors, gen depth 3-6), Pedigree Chart (bidirectional Reingold-Tilford, progressive disclosure, popover/bottom sheet), mode toggle, state persistence |
| TS6 | TypeScript 6 upgrade (typescript ^6.0.2, typescript-eslint ^8.58.0) |
| 5.6 | Batch Geocoding: `searchWithMetadata()` with confidence scoring, `/api/geocoding/batch` + `/apply` endpoints, Settings review dialog with filter/search, site_name extraction from dropped parts, original location preservation in `_gedcom.original_locations` |
| 5.6.1 | Async Batch Geocoding: Background job system (`JobManager` with EventEmitter), SSE progress streaming (`/batch/stream`), server-side result persistence (`_meta/.batch-geocode-results.json`), resumable review sessions (selections saved to server), Zustand store for cross-navigation state, non-blocking UI during scan |
| 5.2.0 | Schema 5.1: event date ranges — `end_date`/`sort_end_date` added to `EventSchema`, `PersonSchema` version bumped with auto-migration from `"5.0"`, `parseDateRange()` utility, GEDCOM Import populates ranges from `BET … AND …` and `FROM … TO …`, EventEditorDialog range toggle, PersonTimeline displays spans |
| 5.2 | Map View (`/map`): bundled offline Natural Earth basemap (no third-party CDN), MapLibre + deck.gl event overlay with zoom-crossfaded embers + heatmap → pins → focal path, dual-handle Radix time slider with step playback, scope filter (Everyone / Focal / Lineage) sharing `useFocalStore`, top-bar collapsible event-type filter popover (doubles as the legend), deep-link contract round-trip, mobile 40 vh drawer with swipe-to-dismiss, LRU(32)-cached `GET /api/map/events` invalidated via `graph-updated`. See `SPECIFICATION.md §6.11`. |
| 5.2.1 | Map View perf + UX overhaul: **GPU time filtering** (`DataFilterExtension` on pins/embers/heatmap via `FilteredHeatmapLayer`, which fixes three upstream deck.gl 9.3 bugs) → scrubbing/playback are uniform-only updates; **live scrub** (rAF-throttled window updates during drag); data-keyed memos (structural sharing survives refetches); pre-parsed event years; pruned `places.json` to renderable ranks (−21%); **step semantics fix** (step = 1/10/100 yr as labeled; seed width stays 5/20/100; playback clamps step to window width); slider redesign (event-count histogram strip, extent labels, centered window readout, real tooltips, focus-aware keyboard guard); `?t/t_end` deep link no longer clobbered by extent seeding; **dynamic range** (ember under-layer + threshold 0.01 + gamma-compressed ramp — sparse events never vanish); **stacked-event picking** (`pickMultipleObjects` → co-located list in drawer); desktop drawer docks right (fixed over-constrained CSS); removed dead ~25 m jitter (sub-pixel at zoom-8 cap). |
| 5.2.2 | Map View zoom-choppiness fix: zooming below zoom 5 dropped ~13 frames per 0.5-zoom step (200–250 ms stalls, GPU-side — no JS long task) while zoom ≥ 5 held a flat 16.7 ms. Two causes, both in `buildMapLayers`: the inline `_subLayerProps` literal made every layer rebuild aggregation-dirty (`"props._subLayerProps changed shallowly"` — it is not in `HeatmapLayer`'s `ignoreProps`), forcing an immediate re-aggregation; and `HeatmapLayer`'s max-weight reduction draws `weightsTextureSize²` vertices that all blend into one texel — 4.19M at the 2048 default. Fixed by hoisting `HEATMAP_SUBLAYER_PROPS` to module scope and setting `weightsTextureSize: 1024`. Measured after: low band mean 26.4 → 17.1 ms, worst frame 250 → 49 ms, aggregations per sweep 6 → 1 (zoom-in) with no dirty-prop churn; heatmap output unchanged. See `SPECIFICATION.md §6.11`. |
| 6.1 | Self-hosting: backend serves the built client (`CLIENT_DIST`, SPA fallback, Vite `assetsDir: 'static'`); `HOST` (default `localhost`) and refusal to start on a non-loopback host without a login (`ALLOW_UNAUTHENTICATED` opt-out); CORS same-origin by default (`CORS_ORIGINS`); `Secure` cookie by request protocol; `GET /api/auth/session`; auth guard covers `/api/*` and `/assets/*` only. Client login page (`features/auth/`), session gate with 401 re-check, Sign out. `npm run auth:add-user`. `Dockerfile`, `compose.yaml` (127.0.0.1 port, Cloudflare Tunnel profile, fixed `TRUST_PROXY`), `.env.example`, `backup/` (nightly git push LaunchAgent). Tests: `tests/api/SelfHosting.test.ts`, `tests/core/authUsers.test.ts`, `client/src/shared/api/auth.test.ts`, `tests/e2e/self-hosted-login.test.ts` (production build + login on :3001). Closes Phase 5.9 items 1–3. See `SPECIFICATION.md §5.4, §7.3, §7.4`. |
| SEC-1 | CodeQL triage (first scan after the org transfer): **path traversal** fixed — story `:id`, asset `:filename` (param + body) and stored asset names must be a single path segment (`src/core/safePath.ts`), and `TransactionManager` rejects writes outside the data dir; previously `..%2F` params or `assets: ["../x"]` could read/overwrite/delete files outside it. **GEDCOM line-parser ReDoS** fixed (quadratic backtracking that also dropped lines containing U+2028; bare-CR terminators now accepted). **Rate limiting** for shared multi-user instances (`@fastify/rate-limit`): all API routes 600/min keyed per user (or per IP when anonymous), static `/assets/` exempt, login 10/min/IP; `RATE_LIMIT_MAX` and `TRUST_PROXY` env config. Remaining alerts are false positives (slug regex, excerpt sanitizer, JSON "reflected XSS"). **Flaky-test root causes** fixed along the way: API test files shared `tests/fixtures/data` while Vitest runs files in parallel (now a per-file temp copy via `tests/fixtures/fixtureDataDir.ts`), and a leftover search-index debounce timer after `hydrate()` (now `GraphEngine.close()` flushes a serialized write queue). See `SPECIFICATION.md §5` Path Safety. |
| SEC-2 | Stored XSS (Phase 5.9 item 10): user-written Markdown and uploaded files must not run script for other users. Milkdown already rendered raw HTML as text and emptied `javascript:`/`data:` link hrefs; image sources now pass through `safeImageSrc` (`client/src/shared/lib/safeUrl.ts`, Crepe `proxyDomURL`), which drops `javascript:`, `data:image/svg+xml` and other non-image schemes. `/assets/` responses (except PDFs) carry `Content-Security-Policy: sandbox; script-src 'none'; object-src 'none'`, since SVG uploads opened directly would otherwise run script on the app origin; every response carries `X-Content-Type-Options: nosniff`. Tests: `tests/e2e/stored-xss.test.ts`, `client/src/shared/lib/safeUrl.test.ts`, `tests/api/SelfHosting.test.ts` (security headers). See `SPECIFICATION.md §7.3` Content Safety. |
| 5.9.5 | Optimistic concurrency (Phase 5.9 item 5): a person or story file's version is a hash of its bytes on disk (`src/core/EditCoordinator.ts`), so watcher re-reads of the server's own writes never change it. `GET /api/people/:id` and `/api/stories/:id` return `_version` + `ETag`; their `PUT`s take `If-Match` and return `409 { code: "CONFLICT", current, current_version, modified_by, modified_at }` when stale (no header: last write wins). Every person/story write reports `ETag` + `X-Previous-Version` and runs under a per-file lock (`src/api/versioning.ts`), and uploads read the file only after the upload, so a save during an upload is no longer overwritten. Client (`shared/api/versions.ts`): writes are serialized per entity and resolve their base version when sent; Story Editor and Notebook keep the version they started from (`useEditBase`), following only their own writes; a 409 opens `ConflictDialog` (their text vs mine; Overwrite with mine / Keep theirs / Copy my text) and pauses auto-save; short-lived editors show a conflict toast with Overwrite (`useSavePerson`, `notifyConflict`). Also fixed: the Notebook closed before its save finished (a failed save lost the text), the event editor reset its form whenever the cached person changed, and `MilkdownEditor` destroyed Crepe before its async `create()` finished, leaving an orphaned second editor after a tab switch that took the typing while Save sent an empty notebook. Review fixes: a failed `POST /api/people` no longer leaves the person in the graph; people whose file name is not their id are saved to that file (every save after the first used to conflict); an unreadable person file matches only `If-Match: *`; 409 bodies carry `current_version` (Overwrite uses it, or `*`, so it cannot loop when `current` is missing); a story 409 puts `current` in the cache; Discard after a conflict shows their version instead of the snapshot. Tests: `tests/api/Concurrency.test.ts`, `tests/core/EditCoordinator.test.ts`, `client/src/shared/api/versions.test.ts`, `tests/e2e/concurrent-editing.test.ts`, `tests/e2e/person-notebook.test.ts`. See `SPECIFICATION.md §5.5`. |
| 5.9.4 | Roles: `role: admin \| editor \| viewer` per user in `auth.yaml` (absent = `admin`, so existing installs keep working); `auth:add-user --role` (first user admin, later editor). One `onRequest` role guard keyed on the matched route (`src/api/middleware/roles.ts`): `viewer` for reads, `editor` for writes, `admin` for GEDCOM replace import, rebuild, person deletion and asset-file deletion (route `config.role`; GEDCOM checks its multipart `mode` in the handler). Role read from `auth.yaml` per request; a token for a removed user gets 401. `GET /api/auth/session` returns `role`. Client hides controls by role (`usePermissions`) and toasts any 403. Tests: `tests/api/Roles.test.ts`, `tests/core/authUsers.test.ts`, `client/src/shared/api/auth.test.ts`, `tests/e2e/roles.test.ts`. See `SPECIFICATION.md §7.3`. |

---

## Remaining Work

### Known Bugs

- [x] **API-created people lost `scrapbook_md` on their next edit** (data loss). `GraphEngine.loadHeavyFields()` finds the YAML via `reverseFileMap`, which was only filled at boot or when the watcher re-read a file. When self-write dedup matched the watcher's event path, a person created via `POST /api/people` never got an entry, so `GET` returned an empty notebook, the next `PUT` rewrote it with `scrapbook_md: ''`, and batch geocode apply skipped them. Relative `DATA_DIR` and macOS `/var` → `/private/var` paths masked it because dedup silently missed. Fixed: `POST` registers the file via `GraphEngine.registerPersonFile()`, and self-write and `fileMap` keys are canonicalized (realpath of the parent dir) so they match the watcher's paths regardless of how `DATA_DIR` is spelled. With dedup now working for a relative `DATA_DIR`, asset force-delete updates the affected story nodes itself instead of relying on the watcher re-reading them, and deleting a person's YAML outside the app removes them from the graph. Covered by `tests/api/PersonHeavyFields.test.ts`, `tests/core/WriteDedup.test.ts`, `tests/core/GraphEngineHotPatch.test.ts` and `tests/api/Assets.test.ts`.
- [x] **Story/notebook save right after typing lost the latest edits** (data loss). `MilkdownEditor` reports changes through Milkdown's debounced `markdownUpdated` listener, so saving within the debounce window sent stale content (an empty body for a story typed quickly and created at once). Fixed: `MilkdownEditor` exposes `getMarkdown()` via ref, and story save/autosave and the person notebook save read the editor directly. Covered by `tests/e2e/stories.test.ts` and `tests/e2e/person-notebook.test.ts`.
- [x] **Git versioning stops after a file is written then deleted within one commit batch**. `TransactionManager.commitPending()` replayed the batch in order, so a file written and then deleted before the debounced commit (create then delete a person within 5 s, upload then delete an asset) made `git.add` throw; the catch re-queued the whole batch, poison entry included, and every later commit failed until restart. Each batch now collapses to one entry per path and stages that path from its final state on disk (`git.add` if present, `git.remove` otherwise, a no-op for untracked paths). A batch that nets out to no change creates no commit, and the commit message lists only paths that actually changed. Covered in `tests/core/TransactionManager.test.ts`.
- [x] **Notebook text lost after switching tabs while editing** (data loss; every time under React StrictMode in development, in production whenever an editor unmounts during its async start-up). `MilkdownEditor` called `crepe.destroy()` in its effect cleanup even when `crepe.create()` had not resolved yet, which does nothing; the late `create()` then attached a second, orphaned editor and took the ref. After Edit → another tab → Notebook in development, typing went into the orphan while Save read the other editor and saved an empty notebook. Cleanup now destroys only after `create()` settles. Covered by `tests/e2e/person-notebook.test.ts`.
- [x] **Batch geocode apply changed the graph before it wrote.** `POST /api/geocoding/batch/apply` shallow-copied the slim person, so it changed the graph's event objects (and the shared `update.place`) before validating and writing; an invalid place left the graph out of step with disk. Now every update is validated first (`400`, nothing written), events and places are copied, and the graph changes only through `writePersonFile`. Test: `tests/api/BatchGeocoding.test.ts`.
- [x] **Story edits typed during an auto-save were never saved.** `StoryDetailPage` `doSave` called `setIsDirty(false)` after the PUT even if the user typed meanwhile, so those edits weren't auto-saved and leaving didn't warn. Dirty now clears only when the editor and frontmatter still equal what was sent. Test: `tests/e2e/stories.test.ts` (delays the PUT with `page.route`).
- [ ] **Person PUT writes unvalidated fields** (note, not scheduled). `PUT /api/people/:id` validates the merged object with `PersonSchema.parse` but writes the unparsed `merged`, so unknown request-body fields reach the YAML; only `_version`, `_computed` and `timeline` are stripped.
- [ ] **Saving an event right after uploading to it can drop the upload's link** (note, not scheduled). The event dialog builds `events` from the cached person; if it saves before the person refetches after an event-media upload, the new link is lost. Sub-second window.
- [x] **`tests/e2e/geocoding.test.ts` failed on reruns against a used data dir** (test bug, not order dependence). It passes alone after `setup.ts`; it failed when rerun with bare `npx playwright test`, which reuses the previous run's `e2e-data`. Two defects: `locator('div').filter({ hasText }).first()` resolved to the page container, not the asset card, so the location check matched every London-geotagged asset on `/assets` (strict-mode violation once there were two); and `afterAll` unlinked uploads without `?permanent=true`, leaving each run's geotagged JPEG on disk. The card locator is now scoped to this run's image and title, the test searches `/assets` for its unique filename first (the grid is virtualized and name-sorted, so the card could otherwise sort past the rendered rows), and both `geocoding` and `asset-management` cleanups delete the file.

### Dependency Maintenance

- [x] **`maplibre-gl` 5.24.0 → 6.11** (client). Closes Dependabot alert #170 (critical, XSS sanitizer bypass in `DOM.sanitize()`); replaces PR #127. v6 is ESM-only (named imports) and can't find its tile worker through a bundler, so `MapView.tsx` registers a Vite-bundled worker with `setWorkerUrl()`. The visual-regression baselines match unchanged, and `tests/e2e/map-view.test.ts` now fails CI if the basemap doesn't load.
- [x] **Dependabot grouped update PRs fail CI**: #132 (backend, 21 updates) merged after adapting to js-yaml 5 (`src/core/yaml.ts`). #130 was superseded by #140 (client, 44 updates), which fixes the 32 React Compiler lint errors from `eslint-plugin-react-hooks` 7.1 (refs read during render, unpreservable memoization) and adds e2e coverage for map pin clicks and story create/autosave/discard.
- [x] **Security alert sweep (Dec 2026)**: closes all 14 open Dependabot alerts and CodeQL #45. Backend lockfile bumps `cross-spawn` 7.1.2, `fast-uri` 3.1.9/4.2.4, `ip-address` 10.7.7. Client gets scoped overrides because upstream ranges pin vulnerable versions: `micromark-extension-math` → `katex ^0.19.1` (it asks for ^0.16), `@tailwindcss/typography` → `postcss-selector-parser ^6.1.5`. Remove them when upstream updates its ranges. `slugify` in `src/utils/idGenerator.ts` no longer uses the polynomial `-+$` trim regex.

### Phase 5.2 — Map View (`/map`)

Implementation is complete except for the user-flow E2E test. See `SPECIFICATION.md §6.11` for the authoritative spec; this section tracks only what's still open.

- [ ] **5.2.24** — Playwright user-flow E2E (`tests/e2e/map.spec.ts`). **Deferred** until in-flight UX polish settles — writing the suite now would mean rewriting it as the rough edges get fixed. The visual-regression harness (`tests/e2e/map-snapshots.spec.ts`, `npm run test:visual`, 10 baselines across 5 locations × light/dark) already covers basemap rendering, but it needs manually started dev servers and doesn't run in CI. In the meantime, the smoke test `tests/e2e/map-view.test.ts` checks in CI that the map loads without worker errors.

When this lands, cover: pin click → drawer; URL share round-trip; scope switch with a focal set; event-type filter (uncheck `census` → pin count drops); slider drag → heatmap changes; dark-mode toggle → background color changes. Seed via the existing `setupTestDataDir()` helper with a fixture of ≥3 geocoded events.

Manual smoke test (post-UX-polish): backend on `:3000`, frontend on `:5173`, DevTools → Offline → `/map` shows countries/states/cities/graticules from `localhost` only; toggle dark mode (no relayout flash); set focal on `/`, switch to Lineage scope, drag both slider handles, press Space; click a pin and reload the URL in a new tab; resize < 768 px and swipe the drawer down to dismiss.

### Phase 5.6 — Private Mode & Guest Mode

1. `private?: boolean` on `PersonSchema` (default false). Lock icon toggle in Identity Panel.
2. API middleware: filter `private: true` from list/search when unauthenticated. Return 404 (not 403) for direct access.
3. Frontend: private persons hidden in guest mode. Witness events show "Private Individual".

### Phase 5.7 — Command Palette Commands

1. Static `COMMANDS` array in CommandPalette (Create Person, Import/Export GEDCOM, Switch Theme, Create Snapshot, Force Rebuild, View Map, View Assets).
2. Render as 4th `CommandGroup`, wire actions.

### Phase 5.8 — Git History & Recovery

**Backend:**
1. Semantic commit messages via `OperationHint` in `TransactionManager` (create/update/delete person, upload/delete media, import, story CRUD).
2. `getPendingLabels()`, `setBatchHint()`, `flush(messageOverride)` on TransactionManager.
3. `GET /api/system/git-status` (enhanced: branch, dirty, pendingFiles, lastCommit).
4. `POST /api/system/commit` (flush with optional message).
5. `GET /api/system/git-log` + `GET /api/system/git-log/:hash` (paginated history + commit detail).
6. `GET /api/system/snapshots` + `DELETE /api/system/snapshots/:name`.
7. `POST /api/system/restore` (full-repo or single-person scope).
8. `GET /api/people/:id/history` (path-filtered commit log).
9. Extend `GET /system/status` with heap metrics + hydration duration.

**Frontend:**
10. `useGitStatus()` (adaptive polling), `useGitLog()`, `useGitCommitDetail()`, `useSnapshots()`, `usePersonHistory()`, mutation hooks.
11. Settings page: 4 sections (System Status, Git Status + Commit Now, History Log, Snapshots).
12. `RestoreDialog` component (full-repo + single-person scopes).
13. `PersonHistoryTab` as 4th tab in Person Detail Context Panel.
14. Sidebar dirty indicator (branch name + amber dot).

### Phase 5.9 — Shared Multi-User Instances

LegacyGraph should work as a shared instance where several people can edit, not only as a single user on `localhost`. Per-user and per-IP API rate limiting (with `TRUST_PROXY`) is handled in PR #134. The gaps below were found in the code during that work.

**Exposure & auth defaults:** items 1–3 done (Phase 6.1, see Completed Phases).
1. ~~**No login by default, open to the network.**~~ Done: `src/index.ts` listens on `0.0.0.0`, and auth only turns on when `_meta/auth.yaml` exists (`loadAuthConfig` in `src/api/middleware/auth.ts`), so anyone on the network can edit or delete everything. Require auth (or refuse to start) unless bound to loopback, or make the bind address explicit (`HOST`, default `127.0.0.1`).
2. ~~**CORS accepts every origin.**~~ Done: `src/server.ts` registers `@fastify/cors` with `origin: true`, which approves preflights for `DELETE`/`PUT` from any site. With auth off, a page the user visits can modify their tree; with auth on, the `sameSite: 'strict'` cookie blocks it. Default to same-origin, with an allowlist option (`CORS_ORIGINS`).
3. ~~**Session cookie `secure` only in production.**~~ Done: `src/api/routes/auth.ts` sets `secure: isProduction`. A shared instance served over HTTPS without `NODE_ENV=production` gets non-secure cookies. Tie this to the actual protocol, or document it.

**Authorization:**
4. ~~**No roles.**~~ Done (5.9.4, see Completed Phases): every signed-in user could do everything, including GEDCOM import in replace mode, `POST /api/system/rebuild`, and permanent asset deletion. Phase 5.6 (guest mode, private persons) is still open.

**Concurrent editing:**
5. ~~**Silent overwrites.**~~ Done (5.9.5, see Completed Phases): `PUT /api/people/:id` and `PUT /api/stories/:id` merged the patch into the current state with no version check, so the last save won. They now take `If-Match` (file-content versions) and return `409 CONFLICT`, and the client shows who changed what and offers overwrite or keep theirs. `modified_by` is in-memory only (lost on restart); item 7 would give a durable answer from git.
6. ~~**API-created people lose `scrapbook_md` on the next edit**~~ — fixed, see **Known Bugs** above.

**Attribution & accounts:**
7. **Git history doesn't show who changed what.** `TransactionManager` commits as the git config author or the default `LegacyGraph <legacygraph@localhost>`. Pass the authenticated user into writes and commit as them, or add a `Co-authored-by`/trailer per batch; batched commits that mix users need splitting per author. Coordinate with Phase 5.8 (Git History).
8. **Account management is manual.** Users are added by hand-editing `auth.yaml` with a bcrypt hash. Add user CRUD for admins and self-service password change.
9. **Sessions can't be revoked.** Logout only clears the cookie; a JWT stays valid until `session_expiry`. Add a revocation list or per-user token version checked in `verifyToken`, so removing a user or changing a password takes effect immediately.

**Content safety:**
10. ~~**Stored XSS via story / scrapbook Markdown is unverified.**~~ Done (SEC-2): Milkdown already escaped raw HTML and emptied `javascript:` links, but image sources kept `javascript:` and `data:image/svg+xml` URLs (now filtered by `safeImageSrc`), and uploaded SVGs opened directly from `/assets/` could run script on the app's origin (now sandboxed by CSP). `nosniff` added on every response.

**Suggested order:** ~~5~~ → ~~4~~ → 7 → 9 → 8. Handoff prompt for the remaining items (plus the two open bugs from #167): `docs/multi-user-next-steps.md`. (`npm run auth:add-user` now covers adding users and changing passwords from the command line; item 8 is about doing it in the app.)

### Phase 6 — Distribution & Deployment

1. ~~Docker multi-stage build (frontend + backend).~~ Done, see Completed Phases (6.1).
2. Electron desktop wrapper.
3. CI/CD GitHub Action (Vitest + Playwright on PRs).
4. "Living Surname" anonymization (requires Phase 5.6).
5. GEDCOM Export UI (Command Palette trigger).
