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
| 6.2 | Fresh-install fixes for self-hosting, found by running the README's Docker steps against an empty data folder: every save logged `Commit failed: Could not find HEAD` (no repository, so nothing was versioned or backed up), `git-status` returned 500 once a write was pending, the people watcher failed with `Bad file descriptor` (no `people/`), so hand edits never reached the app, and `/assets/` warned that its root was missing. The server now prepares the data folder at startup (`src/core/dataDir.ts` `prepareDataDir`): `people/`, `stories/`, `assets/`, `_meta/`, and a git repository on `main` when `.git` is missing (`ServerConfig.initRepo`, default true). `scripts/docker-smoke.sh` runs the image's first run end to end (login, health check, an edit committed on `main` through a `docker stop`), and CI runs it after building the image. Tests: `tests/core/dataDir.test.ts`, `tests/api/SelfHosting.test.ts` (empty data folder). See `SPECIFICATION.md §7.4`. |
| 6.5 | GEDCOM export end to end (Phase 6 item 5): `GET /api/export/gedcom` (viewer role, not a guest route, private people included and marked `RESN privacy`, `503` while hydrating, dated `.ged` attachment, `no-store`); Settings → Data **Download GEDCOM** and the Command Palette's **Export GEDCOM** action, both hidden for guests (`canExport`). The exporter existed but nothing called it; fixes found on the way: linear instead of quadratic (50,000 synthetic people: serializer 7.5 s → 0.1 s; whole request ~1.1 s, so no streaming), parents and partners of unknown or the same sex no longer dropped, divorces exported (`DIV`), multi-line and long notes as `CONT`/`CONC`, occupation title and education institution as the `OCCU`/`EDUC` values, deterministic `@F1@`… family ids. Import now reads `RESN privacy` as `private: true` and `CENS`/`EDUC` as census and education events (they used to land in `_gedcom`; round-trip tests check every re-imported person validates). Review fixes (PR #185): line breaks in names, dates, places and other one-line fields could start a new record (now one line, cut at 200 characters); `@` escaped as `@@` and read back; splits never break an emoji or an `@@`; long and multi-line `_gedcom` values and scrapbook indentation come back whole (import keeps a value's own spacing); only `_gedcom` entries that are valid tags with text values are written; no pointers to people missing from the graph; a third parent gets a family of their own; same-sex couples follow §4.3; each person lists `FAMC`/`FAMS`; the header has a GEDCOM `DATE` and a `SUBM` record; a person deleted mid-export is skipped instead of a 500; the download URL is revoked after 40 s, not at once; the filename test is safe across midnight UTC. 50,000 people after these: serializer ~0.15 s, request ~1.2 s, 15.2 MB. Tests: `tests/api/GedcomExport.test.ts`, `tests/core/gedcom/ExportRoundTrip.test.ts`, `tests/core/gedcom/RoundTrip.test.ts` (divorce assertion enabled), `client/src/shared/api/gedcom.test.ts`, `client/src/shared/api/auth.test.ts`, `tests/e2e/gedcom-export.test.ts`. See `SPECIFICATION.md §5.3` (contract; what is and is not exported), §4.3, §6.4, §6.8.2. |
| 6.6 | Linux backup schedule (Phase 6 item 6): `backup/install.sh` picks the platform by `uname -s`. Linux: a systemd user service + timer (`legacy-graph-backup.{service,timer}` in `${XDG_CONFIG_HOME:-~/.config}/systemd/user`, nightly 03:45, `Persistent=true`, output appended to the log; prints `loginctl enable-linger` when lingering is off), needs systemd 240+ for `StandardOutput=append:`), or a marked crontab line where `systemctl --user` is unavailable (other lines kept; a systemd install removes an earlier cron line; a `crontab -l` error other than "no crontab for" aborts without writing; uninstalling the only line runs `crontab -r`; a missing `crontab` fails only without systemd too). Refuses to run as root and refuses settings containing control characters. `ExecStart` uses zsh as `PATH` finds it, unresolved. `install` is idempotent, `run` runs one backup through what is installed, `uninstall` removes it on both platforms. `LG_DATA_DIR` / `LG_BACKUP_REMOTE` / `LG_BACKUP_LOCAL` set at install time are written into the schedule (now on macOS too, plist `EnvironmentVariables`); unset ones still come from `.env`. Logs: `~/Library/Logs/legacy-graph-backup.log` (macOS), `${XDG_STATE_HOME:-~/.local/state}/legacy-graph/backup.log` (Linux), passed as `LG_BACKUP_LOG`; `backup.sh`'s failure message names it (it named the macOS path everywhere). README Backups section documents Linux and that the timer runs on the Docker host. Spec: `SPECIFICATION.md §7.4` (Backups, Backup schedule). Tests: `tests/backup/installScript.test.ts` (temporary `HOME`; `uname`, `id`, `launchctl`, `systemctl`, `loginctl`, `crontab` stubbed on a `PATH` that cannot reach the real ones), `tests/backup/backupScript.test.ts` (log named in failures). |
| 5.7 | Command Palette commands: every `SPECIFICATION.md §6.4` command in the palette's **Actions** group, hidden from roles that may not use it (guests see nothing that writes or exports): Create Person (editors; the new-person dialog), Import GEDCOM (editors; Settings → Data, `/settings#data`), Export GEDCOM (signed-in), Switch Theme, Create Snapshot (editors; Settings' New Snapshot dialog), Force Rebuild (admins; asks first), View Map, Show focal lineage on Map, View Assets. Actions are filtered by the typed query (every word in the label or a keyword) instead of hiding once the user types; the list, role gates and matching are a pure module (`client/src/features/search/paletteCommands.ts`), and `cmdk`'s own filtering is off. Force Rebuild's confirmation is new and shared with Settings → Cache Management (`ForceRebuildDialog`, an alert dialog with Cancel and Rebuild; the Settings button had none). The rebuild stays "Rebuilding…" until `POST /api/system/rebuild` settles (it replies after rehydration), then toasts "Graph rebuilt"; a second one while it runs is ignored (`useForceRebuild.ts`, app-wide state). A dialog a command opens waits until the palette has finished closing (`onCloseAutoFocus`): opened during the palette's exit, an Escape right away was lost; reopening the palette drops a dialog still waiting. For a typed query, actions appear only with the search results (`actionsReady`), so Enter during the debounce runs nothing. Search results show in server order (no client-side fuzzy re-filtering). Import GEDCOM re-run on `/settings#data` scrolls back to Data; `/import` redirects to `/settings#data`. `CreatePersonDialog` is mounted only for editors, the rebuild dialog only for admins. §6.4's stale "Import GEDCOM → `/import`" fixed. Spec: `SPECIFICATION.md §6.4` (Commands List), §6.12 (Cache Management). Tests: `client/src/features/search/paletteCommands.test.ts`, `client/src/shared/lib/useForceRebuild.test.ts`, `tests/e2e/command-palette.test.ts` (viewer, editor and admin on :3001), `tests/e2e/guest-mode.test.ts` (a guest's commands). |
| 6.7 | Fonts served by the app instead of Google Fonts (`SPECIFICATION.md §6.1`): `@fontsource-variable/{inter,fira-code,merriweather}` (OFL 1.1) imported in `client/src/index.css`, so Vite puts 31 WOFF2 files (1.37 MB, one per script and style; most pages load two, about 109 kB) under `/static/`. Same designs as before: axes, metrics and outlines match Google's files, and before/after screenshots match. The families are now named `… Variable`, also in the graph's canvas labels, the story title and Milkdown's theme. The render-blocking Google stylesheet is gone: held for 6 s, it used to hold the first paint for 6.3 s. It was suspected of a rare e2e timeout on a blank page, which was never reproduced, so this is not known to fix that. Tests: `tests/e2e/fonts.test.ts` (Google Fonts blocked; dev and production build), `scripts/docker-smoke.sh` |
| SEC-1 | CodeQL triage (first scan after the org transfer): **path traversal** fixed — story `:id`, asset `:filename` (param + body) and stored asset names must be a single path segment (`src/core/safePath.ts`), and `TransactionManager` rejects writes outside the data dir; previously `..%2F` params or `assets: ["../x"]` could read/overwrite/delete files outside it. **GEDCOM line-parser ReDoS** fixed (quadratic backtracking that also dropped lines containing U+2028; bare-CR terminators now accepted). **Rate limiting** for shared multi-user instances (`@fastify/rate-limit`): all API routes 600/min keyed per user (or per IP when anonymous), static `/assets/` exempt, login 10/min/IP; `RATE_LIMIT_MAX` and `TRUST_PROXY` env config. Remaining alerts are false positives (slug regex, excerpt sanitizer, JSON "reflected XSS"). **Flaky-test root causes** fixed along the way: API test files shared `tests/fixtures/data` while Vitest runs files in parallel (now a per-file temp copy via `tests/fixtures/fixtureDataDir.ts`), and a leftover search-index debounce timer after `hydrate()` (now `GraphEngine.close()` flushes a serialized write queue). See `SPECIFICATION.md §5` Path Safety. |
| SEC-2 | Stored XSS (Phase 5.9 item 10): user-written Markdown and uploaded files must not run script for other users. Milkdown already rendered raw HTML as text and emptied `javascript:`/`data:` link hrefs; image sources now pass through `safeImageSrc` (`client/src/shared/lib/safeUrl.ts`, Crepe `proxyDomURL`), which drops `javascript:`, `data:image/svg+xml` and other non-image schemes. `/assets/` responses (except PDFs) carry `Content-Security-Policy: sandbox; script-src 'none'; object-src 'none'`, since SVG uploads opened directly would otherwise run script on the app origin; every response carries `X-Content-Type-Options: nosniff`. Tests: `tests/e2e/stored-xss.test.ts`, `client/src/shared/lib/safeUrl.test.ts`, `tests/api/SelfHosting.test.ts` (security headers). See `SPECIFICATION.md §7.3` Content Safety. |
| 5.9.5 | Optimistic concurrency (Phase 5.9 item 5): a person or story file's version is a hash of its bytes on disk (`src/core/EditCoordinator.ts`), so watcher re-reads of the server's own writes never change it. `GET /api/people/:id` and `/api/stories/:id` return `_version` + `ETag`; their `PUT`s take `If-Match` and return `409 { code: "CONFLICT", current, current_version, modified_by, modified_at }` when stale (no header: last write wins). Every person/story write reports `ETag` + `X-Previous-Version` and runs under a per-file lock (`src/api/versioning.ts`), and uploads read the file only after the upload, so a save during an upload is no longer overwritten. Client (`shared/api/versions.ts`): writes are serialized per entity and resolve their base version when sent; Story Editor and Notebook keep the version they started from (`useEditBase`), following only their own writes; a 409 opens `ConflictDialog` (their text vs mine; Overwrite with mine / Keep theirs / Copy my text) and pauses auto-save; short-lived editors show a conflict toast with Overwrite (`useSavePerson`, `notifyConflict`). Also fixed: the Notebook closed before its save finished (a failed save lost the text), the event editor reset its form whenever the cached person changed, and `MilkdownEditor` destroyed Crepe before its async `create()` finished, leaving an orphaned second editor after a tab switch that took the typing while Save sent an empty notebook. Review fixes: a failed `POST /api/people` no longer leaves the person in the graph; people whose file name is not their id are saved to that file (every save after the first used to conflict); an unreadable person file matches only `If-Match: *`; 409 bodies carry `current_version` (Overwrite uses it, or `*`, so it cannot loop when `current` is missing); a story 409 puts `current` in the cache; Discard after a conflict shows their version instead of the snapshot. Tests: `tests/api/Concurrency.test.ts`, `tests/core/EditCoordinator.test.ts`, `client/src/shared/api/versions.test.ts`, `tests/e2e/concurrent-editing.test.ts`, `tests/e2e/person-notebook.test.ts`. See `SPECIFICATION.md §5.5`. |
| 5.9.4 | Roles: `role: admin \| editor \| viewer` per user in `auth.yaml` (absent = `admin`, so existing installs keep working); `auth:add-user --role` (first user admin, later editor). One `onRequest` role guard keyed on the matched route (`src/api/middleware/roles.ts`): `viewer` for reads, `editor` for writes, `admin` for GEDCOM replace import, rebuild, person deletion and asset-file deletion, including story media `?permanent=true` and the unused-file cleanup when a story is deleted (route `config.role`; GEDCOM checks its multipart `mode` in the handler). Role looked up on every request in the current `auth.yaml` (reloaded without a restart since 5.9.9); a token for a removed user gets 401. Logout is public (it only clears the cookie). `GET /api/auth/session` returns `role`. Client hides controls by role (`usePermissions`) and toasts any 403 once (callers skip their own failure toast via `toastFailure`). Review fixes: story file deletions (story media `?permanent=true`, admin story deletion) also remove the `assets.yaml` entry; an inline `/assets/<name>` image in another story's body keeps the file; story media `?permanent=true` returns `fileDeleted` and the toast says when the file was kept; the Discard dialog no longer promises editors their uploads are deleted; a refused GEDCOM import shows only the permission toast; a viewer on `/stories/new` sees not found; `auth:add-user` writes the implicit `admin` role when changing a legacy role-less user's password. Second review: **Delete file** deletes a photo the story itself shows inline; a failed `assets.yaml` cleanup no longer fails a story deletion (or leaves it in the graph) or reports a deleted file as kept; person media and asset-library deletion keep files another story shows inline (shared `storiesUsingAsset`, and `force=true` strips the inline images); inline references match only site-relative links, with `<…>` and escaped-parenthesis destinations (`tests/core/assetRefs.test.ts`); a 404 on story media removal no longer toasts that the file is used elsewhere (`storyMediaToast.test.ts`). Tests: `tests/api/Roles.test.ts`, `tests/core/authUsers.test.ts`, `client/src/shared/api/auth.test.ts`, `tests/e2e/roles.test.ts`. See `SPECIFICATION.md §7.3`. |
| 5.9.7 | Git commits by the signed-in user: `writeFile`/`removeFile`/`trackFile` take an optional author, defaulting to the request's user from an `AsyncLocalStorage` write context (`src/core/writeContext.ts`, opened per request before the auth guard). A batch splits into one commit per author (a path written by several goes to its last writer); author `<username> <email>` with optional `email` in `auth.yaml` (default `<username>@legacygraph.local`; `gitIdentity` strips characters git headers cannot hold), committer the server identity. Review fixes: each batch is snapshotted under the write lock when drained, so a write made during a commit is never credited to an earlier author; a failed author's commit is unstaged and re-queued ahead of newer writes while the other authors still commit. Tests: `tests/core/TransactionManager.test.ts`, `tests/api/GitAuthors.test.ts`. See `SPECIFICATION.md §7.1`. |
| 5.9.9 | Session revocation: the JWT carries a session fingerprint (`sv`, an HMAC of username, `token_version`, password hash and role) checked by `verifyToken`, so a password or role change (CLI or hand edit) ends that user's sessions at once; the CLI also bumps `token_version`; a removed user's token is rejected; pre-fingerprint tokens are rejected (one-time sign-out on upgrade). `AuthStore` (`src/core/AuthStore.ts`) holds the live config: on-disk changes (CLI, hand edits) are detected by contents and applied on the next request, invalid files are ignored, and deleting the file never turns auth off while running. Sign out stays cookie-only. Tests: `tests/api/SessionRevocation.test.ts`, `tests/core/authUsers.test.ts`. See `SPECIFICATION.md §7.3`. |
| 5.8 (backend) | Git history & recovery API (Phase 5.8 items 1–9). Semantic commit messages: `OperationHint` (`src/core/writeContext.ts`) passed to `writeFile`/`removeFile`/`trackFile` or set per request with `setOperationHint`, so every file one request writes shares it (`"Add person: Johann Bach (1685)"`, `"Update person: Anna Bach — events, relationships"`, `"Upload photo for: …"`, `"Import 47 people from Bach-Family.ged"`, story create/update/delete); mixed batches keep the `"Update N files: …"` fallback. `TransactionManager.getPendingLabels()`, `setBatchHint()` (current author's writes only), `flush(messageOverride)`, `withRepoLock()` (commit pending, then run with writes held) and `identityFor()`. Read-only history views in `src/core/GitHistory.ts` (log cached per HEAD). Routes: `GET /api/system/git-status`, `POST /api/system/commit` (editor), `GET /api/system/git-log` (+ `:hash` with per-file before/after, binary detection, 50-file truncation), `GET /api/system/snapshots`, `DELETE /api/system/snapshots/:name` (admin), `POST /api/system/restore` (admin; `full` = flush + forced checkout under the repo lock + forced rebuild, detached HEAD; `person` = forward commit through `writePersonFile`, also brings back deleted people), `GET /api/people/:id/history`; `GET /api/system/status` adds heap metrics, `hydrationDurationMs` and `cacheHitRatio`; git-status and commit skip the 503 gate. Fixes found on the way: GEDCOM replace import now stages the person files it deletes (they were never committed, leaving the tree dirty); `POST /api/system/snapshot` uses `description` as the tag message and the signed-in user as tagger (the spec had `description`; the code ignored it). Review fixes (PR #177): a full restore bumps `TransactionManager.repoEpoch`, and writes from requests that started before it are refused (`RepoChangedError`, `409 REPO_RESTORED` on person writes) instead of overwriting restored files; `deleteFile` deletes and stages in one locked step (person delete, GEDCOM replace); history reads share an isomorphic-git object cache per HEAD and memoize per-file history; snapshot names must be valid tag names (`400 INVALID_NAME`, they could write outside `refs/tags` — pre-existing); git-log `:hash` no longer accepts a tag object's hash; `setBatchHint` stamps only the current request's writes; hints carry a `target` id so same-named people are not merged; create-then-edit in one batch stays "Add …"; commit subjects are kept to one line. Tests: `tests/core/TransactionManagerHints.test.ts`, `tests/core/GitHistory.test.ts`, `tests/api/GitHistory.test.ts`. Frontend items 10–14 remain. See `SPECIFICATION.md §7.1, §7.2`. |
| 5.9.8 | In-app user management: admin-only `GET/POST /api/users`, `PATCH/DELETE /api/users/:username` (role, password reset, email, remove); `POST /api/auth/password` for anyone signed in (current password required, `400 WRONG_PASSWORD`, renews this session and ends the others). Same password rules as the CLI; usernames `[A-Za-z0-9._@-]{1,64}`; the last admin can't be removed or demoted (`409 LAST_ADMIN`); password changes and resets rate-limited like login (role/email edits are not); emails checked by the `auth.yaml` schema; an invalid `auth.yaml` on disk is never overwritten (`409 AUTH_FILE_INVALID`); changes go through `AuthStore.update` (serialized, atomic, 0600, never git) and apply without a restart; `409 AUTH_NOT_CONFIGURED` with auth off. Settings → Account (change password) and Settings → Users (admins). Tests: `tests/api/UserManagement.test.ts`, `tests/e2e/user-management.test.ts`. See `SPECIFICATION.md §7.3`. |

---

## Remaining Work

### Known Bugs

- [ ] **A missing GeoNames database is invisible to the user.** With no `geonames.db` (the default on a fresh install, including Docker), `GeocodingService` only logs "GeoNames database not found... Place search will return empty results" on the server. In the app, place search (`PlaceSearchCombobox`), reverse geocoding and the batch geocoder just return nothing, which looks like a bug rather than a missing optional setup step. Wanted: (1) expose availability (e.g. `geonames: { available, path }` on `GET /api/system/status`, or a dedicated endpoint); (2) when unavailable, disable place search and the batch geocode panel instead of letting the user search, and show an inline message explaining why; (3) that message says what to do: run `npm run geonames:build` on the host (downloads ~580 MB, builds ~900 MB at `~/.legacy-graph/geonames.db`), and for Docker, build on the host, mount it via `LG_GEONAMES_DIR` and `docker compose restart legacy-graph`; (4) Settings shows the database status (present/missing, version, path) with the same instructions; (5) the Docker `/geonames` mount should be checked at startup and the error should mention it. Needs a `SPECIFICATION.md` update and tests (API status, and e2e for the disabled state and message).

- [x] **API-created people lost `scrapbook_md` on their next edit** (data loss). `GraphEngine.loadHeavyFields()` finds the YAML via `reverseFileMap`, which was only filled at boot or when the watcher re-read a file. When self-write dedup matched the watcher's event path, a person created via `POST /api/people` never got an entry, so `GET` returned an empty notebook, the next `PUT` rewrote it with `scrapbook_md: ''`, and batch geocode apply skipped them. Relative `DATA_DIR` and macOS `/var` → `/private/var` paths masked it because dedup silently missed. Fixed: `POST` registers the file via `GraphEngine.registerPersonFile()`, and self-write and `fileMap` keys are canonicalized (realpath of the parent dir) so they match the watcher's paths regardless of how `DATA_DIR` is spelled. With dedup now working for a relative `DATA_DIR`, asset force-delete updates the affected story nodes itself instead of relying on the watcher re-reading them, and deleting a person's YAML outside the app removes them from the graph. Covered by `tests/api/PersonHeavyFields.test.ts`, `tests/core/WriteDedup.test.ts`, `tests/core/GraphEngineHotPatch.test.ts` and `tests/api/Assets.test.ts`.
- [x] **Story/notebook save right after typing lost the latest edits** (data loss). `MilkdownEditor` reports changes through Milkdown's debounced `markdownUpdated` listener, so saving within the debounce window sent stale content (an empty body for a story typed quickly and created at once). Fixed: `MilkdownEditor` exposes `getMarkdown()` via ref, and story save/autosave and the person notebook save read the editor directly. Covered by `tests/e2e/stories.test.ts` and `tests/e2e/person-notebook.test.ts`.
- [x] **Git versioning stops after a file is written then deleted within one commit batch**. `TransactionManager.commitPending()` replayed the batch in order, so a file written and then deleted before the debounced commit (create then delete a person within 5 s, upload then delete an asset) made `git.add` throw; the catch re-queued the whole batch, poison entry included, and every later commit failed until restart. Each batch now collapses to one entry per path and stages that path from its final state on disk (`git.add` if present, `git.remove` otherwise, a no-op for untracked paths). A batch that nets out to no change creates no commit, and the commit message lists only paths that actually changed. Covered in `tests/core/TransactionManager.test.ts`.
- [x] **A commit failed when a file was deleted while the commit was staging it**. Commits don't hold the write lock, so a request could delete a file between `commitPending()`'s existence check and `git.add`. The whole batch failed (unrelated files too) and waited in the queue for the next write. A `git.add` that fails because the file has just disappeared now stages a removal instead. Commit messages now describe staged removals as deletions (`Person X (deleted)`, or `Delete N files: …`). Covered in `tests/core/TransactionManager.test.ts`.
- [x] **Notebook text lost after switching tabs while editing** (data loss; every time under React StrictMode in development, in production whenever an editor unmounts during its async start-up). `MilkdownEditor` called `crepe.destroy()` in its effect cleanup even when `crepe.create()` had not resolved yet, which does nothing; the late `create()` then attached a second, orphaned editor and took the ref. After Edit → another tab → Notebook in development, typing went into the orphan while Save read the other editor and saved an empty notebook. Cleanup now destroys only after `create()` settles. Covered by `tests/e2e/person-notebook.test.ts`.
- [x] **Batch geocode apply changed the graph before it wrote.** `POST /api/geocoding/batch/apply` shallow-copied the slim person, so it changed the graph's event objects (and the shared `update.place`) before validating and writing; an invalid place left the graph out of step with disk. Now every update is validated first (`400`, nothing written), events and places are copied, and the graph changes only through `writePersonFile`. Test: `tests/api/BatchGeocoding.test.ts`.
- [x] **Story edits typed during an auto-save were never saved.** `StoryDetailPage` `doSave` called `setIsDirty(false)` after the PUT even if the user typed meanwhile, so those edits weren't auto-saved and leaving didn't warn. Dirty now clears only when the editor and frontmatter still equal what was sent. Test: `tests/e2e/stories.test.ts` (delays the PUT with `page.route`).
- [x] **Person PUT wrote unvalidated fields**. `PUT /api/people/:id` validated the merged object with `PersonSchema.parse` but wrote the unparsed `merged`, so unknown request-body fields reached the YAML; only `_version`, `_computed` and `timeline` were stripped. It now writes and returns the parsed result, so unknown fields (top-level and nested) are dropped; heavy fields, the 5.0 → 5.1 upgrade and schema field order are kept. Review follow-ups: `writePersonFile` itself parses, so every person write path (media, event media, asset force-delete, batch geocode apply) writes the parsed person; `_gedcom` in a PUT body is ignored (its schema accepts any content); and a write to a person whose file can't be read is refused with `409 PERSON_FILE_UNREADABLE` instead of overwriting `scrapbook_md`/`_gedcom` with empty placeholders. Covered by `tests/api/PersonPut.test.ts`.
- [x] **Saving an event during or right after an upload to it dropped the upload's link.** Writes to a person are queued per person in the client, and a save reads its `If-Match` when it goes out, after `syncCachedVersions` has moved the cached `_version` to the upload's. So a save built from the cache passed the version check and silently replaced the event's `assets` without the new file (no conflict). Three ways in, all fixed: (1) Update, Delete Event and "Remove from event" were enabled while `uploadEventMedia` was pending; they are now disabled until any upload to the person settles. (2) The cached person kept its pre-upload `events` until the refetch, so reopening the event (or saving another one) in that window lost the link; `useUploadEventMedia` now writes the response's `events` (and the file in `assets`) into the cache with the version. (3) An upload that finished after the dialog was closed or switched to another event added its file to that event's form; it now only updates the form of the event it was for. Covered by `tests/e2e/concurrent-editing.test.ts` (holds the upload or the person refetch with `page.route`).
- [x] **`tests/e2e/geocoding.test.ts` failed on reruns against a used data dir** (test bug, not order dependence). It passes alone after `setup.ts`; it failed when rerun with bare `npx playwright test`, which reuses the previous run's `e2e-data`. Two defects: `locator('div').filter({ hasText }).first()` resolved to the page container, not the asset card, so the location check matched every London-geotagged asset on `/assets` (strict-mode violation once there were two); and `afterAll` unlinked uploads without `?permanent=true`, leaving each run's geotagged JPEG on disk. The card locator is now scoped to this run's image and title, the test searches `/assets` for its unique filename first (the grid is virtualized and name-sorted, so the card could otherwise sort past the rendered rows), and both `geocoding` and `asset-management` cleanups delete the file.

- [x] **Nightly backup broke after a full restore and skipped snapshots.** `backup/backup.sh` pushed only the current branch via `git symbolic-ref`, which fails on the detached HEAD a full restore leaves, so every backup failed with a generic error and edits made before creating a branch were never pushed; snapshot tags and branches made in Settings were never pushed either. Now: all branches unforced, tags forced (a re-created snapshot would otherwise fail every backup), HEAD forced to `latest` (the README restore clones it, since `main` can hold rolled-back data), edits on a detached HEAD unforced to `detached/<id>` per restore (removed once a branch holds them), a warning when `_meta/auth.yaml` is not git-ignored, a portable `date`, and `LG_BACKUP_NOTIFY=0`. README documents restoring. Covered by `tests/backup/backupScript.test.ts`, which CI now runs (installs zsh). Follow-up fixed: `auth:add-user` wrote the `.gitignore` line but nothing committed it, so it was missing from backups and restores. The server now adds it at startup when `auth.yaml` exists and commits `.gitignore` through `TransactionManager` when HEAD's copy lacks it (`src/core/authGitignore.ts`, `tests/api/AuthGitignore.test.ts`); the README restore steps no longer add it by hand. Review fixes (PR #181): a full restore re-commits the line right after checking out (a commit from before it brought back a `.gitignore` without it); the commit is HEAD's `.gitignore` plus the line (`TransactionManager.commitContent`), so hand edits stay uncommitted; an `auth.yaml` already tracked in git gets a startup warning naming `git rm --cached _meta/auth.yaml`, and `backup.sh` warns about it too; the snapshot route on a repository with no commits keeps an existing `.gitignore` instead of overwriting it.

### Responsive layout & consistent navigation

The app is largely unusable on phones (controls pushed off-screen, the app frame stuck scrolled sideways, person page squeezed into three columns) and the spec contradicts itself on the sidebar and top bar. Audit, findings with code locations, target design and a 7-step plan: [`docs/responsive-plan.md`](docs/responsive-plan.md).

- [x] Decide (plan §5), 2026-12-20, all as the plan recommended: **desktop sidebar** gets labels at ≥1280 px, collapsible, collapsed state in `uiStore`; **phone toolbar** is a second row under the top bar with a full-width search and a scrollable chip row (`data-scroll-x`), rare controls in a "⋯" menu; **editing on phones** has full parity for event, person and story edits, while bulk upload and GEDCOM import may stay desktop-first; **search** is a top-bar button at every width, and both `/` and Cmd/Ctrl+K open the palette; **chart compact mode** stays a container rule (the chart's own panel narrower than 640 px), named as such in the spec; **sign-out** is in the nav (drawer on phones) and in Settings → Account.
- [x] 1. Spec rewrite + failing responsive e2e suite. SPECIFICATION.md §6.2.2 rewritten (breakpoints, app frame, nav per width, status indicator, top bar with search button, `PageShell` page anatomy, toolbar row, touch rules, toasts); contradictions fixed in §6.2.1 (theme), §6.2.3, §6.3.2, §6.4, §6.5.1, §6.6, §6.7, §6.8, §6.9.2/§6.9.3, §6.10, §6.11, §6.12, §6.16.5 and §9.3; each spec passage not built yet says "*Target, plan step N*", listed in a table in §6.2.2; `client/README.md` (`/import`, theme). `playwright.config.ts` has `desktop` (whole suite), `tablet` (820×1180) and `mobile` (390×844, touch) projects; the last two run only `tests/e2e/responsive.test.ts`, which runs at 1920×1080 in `desktop`. The suite seeds its own person, photo and story (with six photos, so the filmstrip is wider than a phone) through the API (other tests change `e2e-data`, and the GEDCOM import test replaces every person), waits for them on every route, and checks: no control outside the viewport, the page no wider than the viewport, no box scrolls sideways outside `[data-scroll-x]`, focusing each control (`locator.focus()`) scrolls nothing sideways and overflows no clipping ancestor, the primary action is on screen and clickable; plus the login page (:3001) and the hydration overlay (faked with `page.route`). Every page passes at desktop. Failing today, so marked `test.fixme` with the step that fixes them: Graph (3 modes) tablet + mobile → step 6; Map mobile → step 6; People mobile → step 4; Person detail tablet + mobile → step 3; Stories tablet + mobile, Story reader and Story editor mobile → 2b; Assets tablet + mobile → 2b (the top bar; the grid itself fits). The checks run once web fonts have loaded (their swap widens the top bar; without the wait tablet Stories passed or failed by timing). `responsive-layout.test.ts` stays until 2a replaces it.
- [x] 2a. App frame and nav. The frame is `h-dvh` with safe-area padding (`viewport-fit=cover` in `client/index.html`) and `overflow: clip` (root, `main`, `PageShell`, the force, fan and pedigree canvases; `min-w-0`/`min-h-0` added where a clip box is a flex item, since a clip box keeps its content-based minimum size). `useBreakpoint()` (`client/src/shared/lib/breakpoint.ts`, Tailwind v4's `md`/`xl` media queries in `rem`, so it agrees with the CSS at any default font size) replaces `Sidebar.tsx`'s `window.innerWidth` check, and every `sm:`/`lg:` variant became `md:`/`xl:` (dialog primitives included). Navigation (`NavItems.tsx`, shared by three forms): a labelled desktop rail, collapsible (`uiStore.navCollapsed`, kept in `localStorage`); the icon rail with tooltips on tablets; on phones a menu button opening a Sheet drawer (labels, Dark mode switch, status) that closes on navigation, Escape or the backdrop and returns focus to the button. Every link is named by its label; Settings shows the branch next to its label and the dirty dot; Sign in / Sign out; the status indicator (`StatusDot` + people count from `GET /api/stats`, not the status's `nodeCount`, which counts stories too; spec fixed; the system status is now polled every 30 s once ready, so it turns red when the server goes away). Top bar: `<header>`, `min-h-14`, the page-action slot wraps, a search button at every width (with the hotkey hint on desktop). Cmd/Ctrl+K opens the palette as well as `/` (`paletteHotkey.ts`). Settings → Account has Sign out. Toasts top-centre on phones, bottom-right from `md`. `tests/e2e/app-shell.test.ts` replaces `responsive-layout.test.ts`; `signInAs` looks for the navigation's Sign out (Settings has one too). With the wrapping top bar, Graph (3 modes), Stories and Assets now pass at tablet, so their tablet `fixme` entries are removed.
- [x] 2b. Page anatomy. `PageShell` takes `title` (the page's only `h1`, in the top bar), `back` ("← Stories", arrow only on phones, named "Back to …"), `primaryAction` (icon-only on phones), `secondaryActions` (ghost buttons from `md`, a "More actions" menu on phones; actions are data, `PageAction`), `search`, `toolbar` (inline in the top bar from `md`, wrapping; on phones a row below it: search full width, then a `data-scroll-x` chip row) and `maxWidth` (`reading`/`content`/`full`, default `full`; step 7 sets the per-page values, so only the story pages (720 px already) and Settings (672 → 720 px) use `reading` so far). Every page uses it: Graph (from md up Find person stays after the mode switch and picker, so switching modes doesn't move the buttons; on phones it is the search field), Map, People, Person (back to People, the name as title, Add Event primary, Write a story secondary; the Identity Panel's name is no longer a heading, and was an `h2` inside a button), Stories, Story reader/editor (the second breadcrumb bar is gone: Edit Story / Save or Create primary, Discard and Delete secondary, the save state as toolbar; the body title is an `h2`; the filmstrip is `data-scroll-x`), Assets, Search and Settings (their own H1s dropped), plus their loading/not-found states, the 404 page and the guest's Settings prompt. `TopBarActions` and the `topbar`/`header` props are gone; `TopBarSlotContext.tsx` became `TopBarSlot.tsx`, used only by `TopBar` and `PageShell` (an ESLint `no-restricted-imports` rule forbids it elsewhere); the top bar shows a title from the route only until a page's `PageShell` mounts. New `shared/ui/dropdown-menu.tsx`. Asset cards' person chips truncate (a long name widened the card past its column at 390 px). Dialogs return focus to what opened them (`shared/lib/returnFocus.tsx`, in `DialogContent` and `AlertDialogContent`; before, most dialogs left it on `<body>`), unless they navigated (the story's Delete and Discard, which navigate after a request, keep focus from returning themselves); the Command Palette no longer keeps focus from returning before a command's dialog opens. Tests: `tests/e2e/page-anatomy.test.ts` (new); the 2b `fixme` entries in `responsive.test.ts` (Stories, Story reader, Story editor and Assets on mobile) removed; `import-view-edit` and `search-navigation` find the name by the top bar's h1 instead of `h2.text-xl`.
- [x] 3. Person page by width (`PersonPanels.tsx`; `PersonDetailPage` still holds the state and builds the panes). Phones: tabs Profile, Timeline, Media, Notebook, More (GEDCOM, History; not for guests; spec §6.5.1 said Assets, now Media as in the plan). Tablets: Profile and Timeline, with the Context Panel in a right-hand Sheet from a **Context** toolbar button; the asset lightbox renders inside the modal drawer (it is not a Radix dialog, so outside it could not be used). Desktop: the three resizable columns each collapse to a 40 px strip, by button or by dragging; sizes and collapsed state in `uiStore.personPanels` for the session, layout rules in `personPanels.ts`. Phone tab and drawer are one state, so turning a phone keeps the open pane; a person opens on Profile, scrolled to the top. Tab lists scroll sideways inside themselves (`data-scroll-x`). The notebook (`NotebookPane.tsx`) hands over the editor's last, debounced typing when it unmounts, so a tab switch or closed drawer doesn't drop it. The hidden file input moved out of the Assets tab, so uploading from the avatar works whatever is open. Timeline cards no longer touch the column's edges. Tests: `tests/e2e/person-layout.test.ts`, `personPanels.test.ts`, `uiStore.test.ts`; the step 3 `fixme` entries in `responsive.test.ts` removed, and its new *Person detail panes* test checks every phone tab and drawer tab.
- [ ] 4. People and Assets lists. Remove the step 4 `fixme` entry (People mobile: the list scroller is wider than the screen).
- [ ] 5. Editors and dialogs (every input ≥16 px on phones).
- [ ] 6. Graph and Map. Remove the step 6 `fixme` entries.
- [ ] 7. Touch and wide-screen polish.

### Dependency Maintenance

- [x] **`maplibre-gl` 5.24.0 → 6.11** (client). Closes Dependabot alert #170 (critical, XSS sanitizer bypass in `DOM.sanitize()`); replaces PR #127. v6 is ESM-only (named imports) and can't find its tile worker through a bundler, so `MapView.tsx` registers a Vite-bundled worker with `setWorkerUrl()`. The visual-regression baselines match unchanged, and `tests/e2e/map-view.test.ts` now fails CI if the basemap doesn't load.
- [x] **Dependabot grouped update PRs fail CI**: #132 (backend, 21 updates) merged after adapting to js-yaml 5 (`src/core/yaml.ts`). #130 was superseded by #140 (client, 44 updates), which fixes the 32 React Compiler lint errors from `eslint-plugin-react-hooks` 7.1 (refs read during render, unpreservable memoization) and adds e2e coverage for map pin clicks and story create/autosave/discard.
- [x] **Security alert sweep (Dec 2026)**: closes all 14 open Dependabot alerts and CodeQL #45. Backend lockfile bumps `cross-spawn` 7.1.2, `fast-uri` 3.1.9/4.2.4, `ip-address` 10.7.7. Client gets scoped overrides because upstream ranges pin vulnerable versions: `micromark-extension-math` → `katex ^0.19.1` (it asks for ^0.16), `@tailwindcss/typography` → `postcss-selector-parser ^6.1.5`. Remove them when upstream updates its ranges. `slugify` in `src/utils/idGenerator.ts` no longer uses the polynomial `-+$` trim regex.

### Phase 5.2 — Map View (`/map`)

Implementation is complete except for the user-flow E2E test. See `SPECIFICATION.md §6.11` for the authoritative spec; this section tracks only what's still open.

- [ ] **5.2.24** — Playwright user-flow E2E (`tests/e2e/map.spec.ts`). **Deferred** (still, as of Dec 2026) until in-flight UX polish settles — writing the suite now would mean rewriting it as the rough edges get fixed. The visual-regression harness (`tests/e2e/map-snapshots.spec.ts`, `npm run test:visual`, 10 baselines across 5 locations × light/dark) already covers basemap rendering, but it needs manually started dev servers and doesn't run in CI. In the meantime, the smoke test `tests/e2e/map-view.test.ts` checks in CI that the map loads without worker errors.

When this lands, cover: pin click → drawer; URL share round-trip; scope switch with a focal set; event-type filter (uncheck `census` → pin count drops); slider drag → heatmap changes; dark-mode toggle → background color changes. Seed via the existing `setupTestDataDir()` helper with a fixture of ≥3 geocoded events.

Manual smoke test (post-UX-polish): backend on `:3000`, frontend on `:5173`, DevTools → Offline → `/map` shows countries/states/cities/graticules from `localhost` only; toggle dark mode (no relayout flash); set focal on `/`, switch to Lineage scope, drag both slider handles, press Space; click a pin and reload the URL in a new tab; resize < 768 px and swipe the drawer down to dismiss.

### Phase 5.6 — Private Mode & Guest Mode

Done (branch `feat/phase-5.6-private-people`), specified in `SPECIFICATION.md §6.14`.
1. ~~`private?: boolean` on `PersonSchema` (default false). Lock icon toggle in Identity Panel.~~ Done: optional (absent = false); `Mark private` / `Private: hidden from guests` toggle for editors; commit detail `— private`.
2. ~~API middleware: filter `private: true` from list/search when unauthenticated. Return 404 (not 403) for direct access.~~ Done. Guest access is opt-in: `guest_access: true` in `auth.yaml`, or the admin's Settings → Users checkbox (`PUT /api/auth/guest-access`). With it on, a request without a session cookie reaches only routes marked `config.guest` (people, person, search, graph, stats, map events, stories, story, asset list, `/assets/`) as a read-only guest; an invalid cookie is still 401. `src/core/privacy.ts` hides private people and stories everywhere a guest can look (lists, search before paging, graph and its edges, stats, map, timelines), returns 404 for them, replaces references with `N_private`, drops `_gedcom`, and hides files linked to private people or stories. `auth:add-user` no longer drops unknown `auth.yaml` keys. Tests: `tests/api/GuestMode.test.ts`, `tests/api/changedPersonFields.test.ts`, `tests/core/authUsers.test.ts`.
3. ~~Frontend: private persons hidden in guest mode. Witness events show "Private Individual".~~ Done: guests get the read-only app with a Sign in button (login page offers Continue as guest); `N_private` renders as a non-link "Private Individual" chip and mention; no GEDCOM/History tabs; Settings asks guests to sign in. There is no witness field in the event schema: the placeholder covers parents, children, siblings, spouses and `partner_id`/`household_id`. Tests: `client/src/shared/api/auth.test.ts`, `tests/e2e/guest-mode.test.ts`.
4. ~~Review fixes (PR #183).~~ Done: mentions saved escaped by the editor (`@N\_…`, `\[\[…\]\]`) are redacted like plain ones (`src/core/mentions.ts`), and the excerpt name lookup never names a private person to a guest; mention ids are stripped before search indexing; `CACHE_SPEC_VERSION` 5.1 (old caches lost `private`); a guest's `?lineage` map walk stops at private people (`getLineage` `exclude`); public `/api/system/status` and the hydration stream leave out node/edge counts without a session; `/assets/` is `Cache-Control: private`; `privacyView` cached per graph version (`guestPrivacyView`); `GET /api/auth/session` reports `sessionExpired`, and the client then shows the login page whose Continue as guest signs out first; relationship chips keyed by index. Tests: `tests/api/GuestMode.test.ts`, `tests/core/mentions.test.ts`, `tests/core/GraphCache.test.ts`, `tests/core/GraphLogic.test.ts`, `client/src/shared/api/auth.test.ts`, `RelationshipSection.test.ts`, `tests/e2e/guest-mode.test.ts`.
Not covered: names typed as free text in stories, notes or file descriptions are not rewritten (documented in §6.14).

### Phase 5.8 — Git History & Recovery

**Backend:** items 1–9 done (5.8 backend, see Completed Phases).
1. ~~Semantic commit messages via `OperationHint` in `TransactionManager` (create/update/delete person, upload/delete media, import, story CRUD).~~
2. ~~`getPendingLabels()`, `setBatchHint()`, `flush(messageOverride)` on TransactionManager.~~
3. ~~`GET /api/system/git-status` (enhanced: branch, dirty, pendingFiles, lastCommit).~~
4. ~~`POST /api/system/commit` (flush with optional message).~~
5. ~~`GET /api/system/git-log` + `GET /api/system/git-log/:hash` (paginated history + commit detail).~~
6. ~~`GET /api/system/snapshots` + `DELETE /api/system/snapshots/:name`.~~
7. ~~`POST /api/system/restore` (full-repo or single-person scope).~~
8. ~~`GET /api/people/:id/history` (path-filtered commit log).~~
9. ~~Extend `GET /system/status` with heap metrics + hydration duration.~~

Still open on the backend (not in the original list, found while building it):
- ~~**Leaving detached HEAD after a full restore.**~~ Done: `POST /api/system/branch { name }` (admin) starts a branch at HEAD and switches to it, committing pending writes first; Settings → Git Status offers it on a detached HEAD. Covered by `tests/api/GitBranch.test.ts`.
- ~~**Semantic messages for asset-library routes**~~ Done: link, unlink, metadata, bulk upload, asset deletion and event media set `OperationHint`s (new kinds `link_asset`, `unlink_asset`, `upload_assets`, `update_asset`, `delete_asset`; event media uses `upload_media`) instead of falling back to `"Update N files: …"` or `update_person — assets`. Covered by `tests/core/TransactionManagerHints.test.ts` and `tests/api/GitHistory.test.ts`. See `SPECIFICATION.md §7.1`. Review fixes (PR #182): a bulk upload's final hint is derived from the request's still-queued `assets/*` writes (`setBatchHint` takes a function), so a commit landing mid-upload is not renamed; a forced asset delete hints `unlink_asset_everywhere` until the file is gone and restamps `delete_asset` only then; story media routes hint `upload_story_media` / `remove_story_media`; merged details split on commas only for field lists.

**Frontend:** items 10, 11 and 14 done (PR #178); 12 and 13 on branch `feat/phase-5.8-restore-ui`.
10. ~~`useGitStatus()` (adaptive polling), `useGitLog()`, `useGitCommitDetail()`, `useSnapshots()`, mutation hooks.~~ Done (`client/src/shared/api/git.ts`, `hooks.ts`; formatting helpers in `shared/lib/gitFormat.ts`). `usePersonHistory()` comes with item 13.
11. ~~Settings page: 4 sections (System Status, Git Status + Commit Now, History Log, Snapshots).~~ Done (`features/settings/GitStatusPanel`, `HistoryLogPanel`, `SnapshotsPanel`). The History Log shows each commit's author, closing the Phase 5.9 "author in the git log UI" item for Settings. The "Restore to this commit" / snapshot "Restore" buttons come with item 12.
12. ~~`RestoreDialog` component (full-repo + single-person scopes).~~ Done (`shared/components/RestoreDialog.tsx`, preview logic in `shared/lib/personSnapshot.ts`), with admin-only Restore buttons in the History Log and Snapshots, the Create branch form on a detached HEAD, and `HydrationProgress` reconnecting when a full restore starts a rebuild. Covered by `tests/e2e/restore.test.ts` and `tests/e2e/roles.test.ts`.
13. ~~`PersonHistoryTab` as 4th tab in Person Detail Context Panel.~~ Done (`features/people/components/PersonHistoryTab.tsx`, `usePersonHistory()`), showing authors.
14. ~~Sidebar dirty indicator (branch name + amber dot).~~ Done: amber dot on the Settings gear, branch in its tooltip.

`COMMIT_DEBOUNCE_MS` (new) sets the commit debounce; the e2e backend uses 10 minutes so `tests/e2e/git-history.test.ts` sees pending writes without racing the auto-commit.

### Phase 5.9 — Shared Multi-User Instances

LegacyGraph should work as a shared instance where several people can edit, not only as a single user on `localhost`. Per-user and per-IP API rate limiting (with `TRUST_PROXY`) is handled in PR #134. The gaps below were found in the code during that work.

**Exposure & auth defaults:** items 1–3 done (Phase 6.1, see Completed Phases).
1. ~~**No login by default, open to the network.**~~ Done: `src/index.ts` listens on `0.0.0.0`, and auth only turns on when `_meta/auth.yaml` exists (`loadAuthConfig` in `src/api/middleware/auth.ts`), so anyone on the network can edit or delete everything. Require auth (or refuse to start) unless bound to loopback, or make the bind address explicit (`HOST`, default `127.0.0.1`).
2. ~~**CORS accepts every origin.**~~ Done: `src/server.ts` registers `@fastify/cors` with `origin: true`, which approves preflights for `DELETE`/`PUT` from any site. With auth off, a page the user visits can modify their tree; with auth on, the `sameSite: 'strict'` cookie blocks it. Default to same-origin, with an allowlist option (`CORS_ORIGINS`).
3. ~~**Session cookie `secure` only in production.**~~ Done: `src/api/routes/auth.ts` sets `secure: isProduction`. A shared instance served over HTTPS without `NODE_ENV=production` gets non-secure cookies. Tie this to the actual protocol, or document it.

**Authorization:**
4. ~~**No roles.**~~ Done (5.9.4, see Completed Phases): every signed-in user could do everything, including GEDCOM import in replace mode, `POST /api/system/rebuild`, and permanent asset deletion. Phase 5.6 (guest mode, private persons) is done too.

**Concurrent editing:**
5. ~~**Silent overwrites.**~~ Done (5.9.5, see Completed Phases): `PUT /api/people/:id` and `PUT /api/stories/:id` merged the patch into the current state with no version check, so the last save won. They now take `If-Match` (file-content versions) and return `409 CONFLICT`, and the client shows who changed what and offers overwrite or keep theirs. `modified_by` is in-memory only (lost on restart); item 7 would give a durable answer from git.
6. ~~**API-created people lose `scrapbook_md` on the next edit**~~ — fixed, see **Known Bugs** above.

**Attribution & accounts:**
7. ~~**Git history doesn't show who changed what.**~~ Done (5.9.7, see Completed Phases). Showing the author in the Settings git log and the person History tab waits for Phase 5.8, which builds those views.
8. ~~**Account management is manual.**~~ Done (5.9.8, see Completed Phases): users were added by hand-editing `auth.yaml`.
9. ~~**Sessions can't be revoked.**~~ Done (5.9.9, see Completed Phases): logout only cleared the cookie, and a JWT stayed valid until `session_expiry`.

**Content safety:**
10. ~~**Stored XSS via story / scrapbook Markdown is unverified.**~~ Done (SEC-2): Milkdown already escaped raw HTML and emptied `javascript:` links, but image sources kept `javascript:` and `data:image/svg+xml` URLs (now filtered by `safeImageSrc`), and uploaded SVGs opened directly from `/assets/` could run script on the app's origin (now sandboxed by CSP). `nosniff` added on every response.

All Phase 5.9 items are done. Still open for shared instances (verified while finishing 5.9):
- ~~**Editors can delete asset files through stories.**~~ Resolved (already enforced since the roles review fixes in 5.9.4, this bullet was stale): `DELETE /api/stories/:id/media/:filename?permanent=true` is admin-only (editors can still detach media), and `DELETE /api/stories/:id` deletes the story for editors but unlinks its unused asset files only for admins. Covered by `tests/api/Roles.test.ts`.
- ~~**Author shown in the git log UI**~~: done in the Settings History Log and the person History tab. The API returns `author` and `email` on every commit (`git-log`, `git-log/:hash`, `people/:id/history`).
- ~~**Phase 5.6** (private persons, guest mode).~~ Done, see Phase 5.6.

### Phase 6 — Distribution & Deployment

Completed Phases rows 6.1 and 6.2 are both item 1 (self-hosting); row 6.5 is item 5; row 6.6 is item 6.

1. ~~Docker multi-stage build (frontend + backend).~~ Done, see Completed Phases (6.1, and 6.2 for the fresh-install fixes).
2. **Electron desktop wrapper.** Open, low priority (Docker self-hosting covers running it as a service). Done when a packaged app starts the backend on loopback against a data folder the user picks and opens the client, needing no login (loopback, `SPECIFICATION.md §7.4`). No spec section yet: write one under §7.4 first.
3. ~~CI/CD GitHub Action (Vitest + Playwright on PRs).~~ Exists: `.github/workflows/ci.yml` runs on pull requests.
4. **"Living Surname" anonymization.** Open. Spec: `SPECIFICATION.md §6.14` ("Living Surname" anonymization), which fixes the scope: only guests are affected; living private people (`private: true`, no death or burial event) appear as "Living <last name>" in references and as anonymous nodes in `GET /api/graph`; the people list, search, stats, map, person page (`404`) and files stay as Phase 5.6 left them. Depends on Phase 5.6 (done): it extends `src/core/privacy.ts` and the `N_private` placeholder rather than replacing them. First step: settle in §6.14 how a placeholder carries its name without the real id. Done when §6.14's "Done when" holds (API tests beside `tests/api/GuestMode.test.ts`, e2e in `tests/e2e/guest-mode.test.ts`).
5. ~~**GEDCOM export.**~~ Done (6.5, see Completed Phases): `GET /api/export/gedcom` (`SPECIFICATION.md §5.3`), Settings → Data **Download GEDCOM**, and the Command Palette action. Tests: `tests/api/GedcomExport.test.ts`, `tests/core/gedcom/ExportRoundTrip.test.ts`, `tests/e2e/gedcom-export.test.ts`.
6. ~~**Linux backup schedule (systemd timer or cron) for `backup/backup.sh`.**~~ Done (6.6, see Completed Phases): `backup/install.sh` installs a systemd user timer on Linux, or a crontab line without systemd. Spec: `SPECIFICATION.md §7.4` (Backup schedule). Tests: `tests/backup/installScript.test.ts`.

### Tech Debt

- **Backend ESLint warnings.** Open. `npm run lint` reports 201 warnings and 0 errors on `main` (Dec 2026); only errors fail CI. Done when the count is 0 (fixed, or a rule turned off in `eslint.config.mjs` with a reason) and `npm run lint` runs with `--max-warnings 0` so they don't come back. Do it in its own PR, not mixed into feature work.

---

## Backlog (from the owner's Obsidian notes)

Imported from `LegacyGraph Backlog.md` (captured Feb–Apr 2026), grouped by area. Nothing here has been triaged against the current code unless marked.
Conventions:
- **(!)** = the owner flagged it important when writing it.
- **(verify)** = may already be fixed or have been a one-off; reproduce before working on it. If it no longer reproduces, check it off with a note.
- **(decide)** = needs a product decision first; settle it in `SPECIFICATION.md`, then build.
- **(unclear)** = the original note lost its context; ask the owner or drop it.
- Pull an item into a numbered phase above when you start it, and tick it off here.
- Already done, so left out: lint in CI (`ci.yml` runs both lints), GEDCOM export (6.5), Map view basics (5.2).

### Backlog: Bugs

**Data and relationships**
- [ ] **(!)** Marriage/divorce is not robust: no married/divorced icon next to spouses; the marriage/divorce event editor doesn't prefill the partner; adding a partner to a marriage event seems to do nothing. (verify)
- [ ] Married people with no kids have no marriage line in the force graph.
- [ ] Duplicate parents for Nathaniel Webster; clicking Elizabeth Howell lists her as her own parent, and her marriages have no partners. Likely a GEDCOM import bug, but also add a defensive check against a person being their own parent (in `GraphLogic` and on write).
- [ ] Selecting a place and then typing something else saves the selected place. (verify)
- [ ] Overwriting people on import leaves their assets behind. Decide whether that is a bug. (decide)

**Stale UI after actions**
- [ ] **(!)** "Failed to delete story" toast although the story was deleted. (verify)
- [ ] People page needs a reload to show people after a GEDCOM import; dashboard person/edge counts don't update until reload.
- [ ] System status doesn't refresh after a rebuild without a reload.
- [ ] Subtle: a document linked to Leo and then an image — his page shows the image like a profile picture, but his icon elsewhere is the default.
- [ ] Icons don't use the cropped profile picture (seems to be only the pedigree chart).

**Editors and dates**
- [ ] Typing right after creating a story drops letters ("This" → "Ts"). Maybe auto-save. (verify; related to the debounce fixes in Known Bugs)
- [ ] Image upload in stories is flaky: needs a click, then another click.
- [ ] Date editing: "abt 2022" in assets isn't saved, so after reload the ISO date shows.
- [ ] Date ranges aren't parsed in the event editor, which makes linking assets confusing (Update stays disabled). (verify; ranges came with 5.2.0)
- [ ] People list date sorting is odd; sort by ISO/`sort_date`.
- [ ] Foreign place names get turned into special characters. Decide whether that is wanted. (decide)

**Layout and visuals**
- [ ] Scrollbar visible on the Settings page only.
- [ ] Story editor is cut off by the left nav on a small window before it auto-collapses.
- [ ] Zoom is jittery on the force graph and pedigree chart.
- [ ] Full-screen graph has a black background in light mode.

**Unclear**
- [ ] Lines disappear during search. (unclear)
- [ ] Searched person should be highlighted. (unclear)

**Tests, logs and build**
- [ ] `Watcher.test.ts` is flaky (watcher suspension timing). CLAUDE.md rule 6: find the root cause.
- [ ] `[TransactionManager] Commit failed ... Invalid checksum in GitIndex buffer` in `tests/api/Assets.test.ts` (DELETE `?force=true`, 409 case). Probably a real race between a commit and an index write.
- [ ] Client build warns about chunks over 500 kB: dynamic `import()` splitting, `manualChunks`, or raise `chunkSizeWarningLimit` with a reason.
- [ ] Lint warning `@typescript-eslint/no-explicit-any` (folds into the Tech Debt lint item).
- [ ] No server log line when the people watcher has started (logs jump from hydration to "Starting FS Watcher"). Check whether that is expected.

### Backlog: Search and command palette (overlaps Phase 5.7)

- [ ] Open search with `/` instead of Cmd/Ctrl-K. Search should be the main thing; drop the extra palette actions (e.g. export) and put "new person" on an `n` shortcut per page. Reconcile with Phase 5.7, which adds more actions. (decide)
- [ ] `/` commands to navigate (graph, people, …).
- [ ] Buttons or syntax to narrow search by type.
- [ ] Global search results: clicking a person/story/place goes to a results page (places go nowhere); go straight to the item instead, with an explicit "see all results" page offering filters and sorting.
- [ ] Story preview text in search is raw Markdown.
- [ ] "perry" finds a person through their venue but not "perry house"; "Leo" doesn't rank Leo first. Define result ordering.
- [ ] Person dropdowns show initials rather than the person's picture.
- [ ] Search for stories from a lineage.

### Backlog: Dates and schema

- [ ] Date picker supporting several precisions.
- [ ] Schema version 1.0 label (currently `5.1`). (decide)
- [ ] Separate maiden name and middle name fields.
- [ ] Store parent type (mother/father, biological/step/adoptive) in `relationships.parents[]`; step-parent support; use it to order parents in the fan chart instead of sex.
- [ ] Drop the `N_` prefix from person IDs. (decide; breaks existing data and links)
- [ ] Nicknames.
- [ ] Age at death as a first-class profile field.
- [ ] Tags do nothing today; at least make them searchable.
- [ ] How to represent parents who never married, and active marriages in GEDCOM. (decide)
- [ ] Detect odd data: several biological parents, adopted parents, parent born after child.
- [ ] How auth should work (partly answered by Phase 5.9 / 6.1: **verify** whether this note is still open).
- [ ] Better synthetic data generator.

### Backlog: Person pages

- [ ] "View in graph": make this person focal and open the graph in the last-used mode.
- [ ] Back buttons: to the people list, or to the graph position you came from.
- [ ] Delete a person from the UI (the API route exists, so **verify** what the UI offers).
- [ ] Smaller headings in the notebook editor.
- [ ] Show when a date can't be parsed in the relationship date fields.
- [ ] Show the raw `.yaml` on the person page (the History/GEDCOM tabs exist; this is the person file itself).
- [ ] Person previews sit far from the content depending on column width.
- [ ] "Focal person" is not intuitive. (decide)

**Timeline and events**
- [ ] Show the person's age at each event.
- [ ] Show institution in the timeline overview.
- [ ] Divorce icon: broken heart or similar.
- [ ] Drop one of immigration/emigration. (decide)
- [ ] Stories on the timeline open a preview first, with a button to the full story.
- [ ] Check that the frontend shows every backend field.
- [ ] Per-event-type schema for fields like site name; fix required fields and field order.
- [ ] Should timelines include relatives' birth/death events? (decide)
- [ ] Separate undated from dated events.
- [ ] Generic events: use their title as the timeline title.
- [ ] More event types need date ranges (5.2.0 covers span types; **verify** which remain).

### Backlog: People list

- [ ] Resizable columns; add place of birth, drop number of assets.
- [ ] Quick order buttons (last added, last edited) like the assets list.
- [ ] Sort/filter on any column; date range filters.
- [ ] Show the current sort (including default) and keep it when returning to the page.

### Backlog: Stories

- [ ] Back button to the person page when coming from one.
- [x] Move the second bar on story pages into the top bar. (Responsive plan, step 2b.)
- [ ] Lineage filter to create a lineage epic ("Chronicle"), also from the graph.
- [x] Responsive layout like the assets list (buttons wrap; "A - Z" must not squish); consistent header layout across people, assets, stories and dashboard. (Responsive plan, step 2b.)

**Assets in stories** (the Crepe editor only offers upload or a link today)
- [ ] An image uploaded from the story editor becomes a real asset the same way as from the assets or person pages (metadata parsed, entry in `assets.yaml`).
- [ ] Search existing image assets (by tagged people) when adding an image to a story.
- [ ] Pasting an image link copies the image and saves it as an asset.
- [ ] Captions written in the editor save to the asset's description, so they show wherever it is used.

### Backlog: Assets

- [ ] Google Photos Takeout JSON import (the owner marked this high value); maybe Apple Photos.
- [ ] Remember sort order on return.
- [ ] Reject duplicate uploads by checksum (no checksum check found in `assets.ts`).
- [ ] HEIC images don't work (HEIC is mentioned in `assets.ts` / `assetMetaUtils.ts`: **verify** what is missing).

### Backlog: Graph views

- [x] Top bar moves down on narrow windows; filter/sort buttons collapse. (Responsive plan, step 2b: the toolbar wraps from `md` and is a row of its own on phones; the graph's own arrangement on phones is step 6.)
- [ ] Replace the "Home > Current Page" breadcrumb, e.g. with going back to the last view and zoom.
- [ ] Danger mode to delete everything.
- [ ] Tooltips.

**Force graph**
- [ ] Nodes show the full name; don't show both the label and the hover card.
- [ ] Arrow keys to move along a lineage; subset graph.
- [ ] Layout differs between first GEDCOM load, reload and "reset view".
- [ ] Unselecting and reselecting a focal person repeatedly stretches the graph.
- [ ] The simulation takes too long.
- [ ] Consider making it a reusable component.

**Fan chart**
- [ ] Click to add a parent.
- [ ] Reset zoom when the focal person changes.
- [ ] Scroll-zoom speed should match the force graph and pedigree chart.
- [ ] Hover states and colors are inconsistent.

**Pedigree chart**
- [ ] Click to add a person.
- [ ] "Contract siblings" buttons are badly placed.
- [ ] "Reset view" should fit all cards; add a button to zoom to the focal person.
- [ ] Flipped orientation positions the tree oddly.
- [ ] Expand all / contract all; expanding an ancestor's siblings also expands their hidden parents.
- [ ] Arrow-key navigation.
- [ ] Show the focal person's partners and descendants (maybe collapsed by default).

**Map view**
- [ ] Max zoom-out repeats the continents; wrap the right edge to the left.
- [ ] Raise the max zoom-in.
- [ ] Hover state for events, like nodes in the force graph.
- [ ] Choose a focal person on the map, with controls in the top bar like the graph page.
- [ ] Remember zoom and position; **verify** what URL deep links add.
- [ ] Dots overlap at the same place (5.2.1 removed the jitter and added stacked picking: **verify**).
- [ ] The step and time-window sliders are confusing together; focal person plus time sliders is buggy. (verify against 5.2.1)

### Backlog: Geocoding

- [ ] Make geotagging opt-in, with a UI to build the database (see also the GeoNames Known Bug). If on, place names must be geotagged or the user picks "other".
- [ ] Type-ahead place search (event editor) should drop the multi-part collection; keep it for batch geocoding.
- [ ] E2E coverage for geocoding.
- [ ] Batch: a "scan failed" that showed results on re-scan; add a restore function for `_gedcom.original_locations`; historic countries (before Italy unified); the edit dialog clears the site name.

### Backlog: Import / export

- [ ] Make GEDCOM import asynchronous like batch geocoding, with its own progress page. Today it drops you on the graph page; with a prior focal person it ends in an odd state (assets and stories left unlinked). Does the backend finish if the window closes?
- [ ] `[GraphEngine] People watcher error: Events were dropped by the FSEvents client` after an overwrite import: find out how to avoid it.
- [ ] "Add to existing people" import is untested; give it a review screen like Geocode Locations.
- [ ] Settle which GEDCOM data is imported (keep Ancestry sources; check that PAGE and other references are still dropped); end-to-end test with a representative file.
- [ ] Settings → Data: point the app at another data directory already in LegacyGraph format, leaving the old one intact.
- [ ] Clarify what snapshots and undo/restore are for (Phase 5.8 now covers restore: **verify** whether this is answered).

### Backlog: Code quality

- [ ] Review the client linter rules.
- [ ] Reorganize components; delete unused ones.
- [ ] Split the biggest files: `EventEditorDialog` (851 lines), `RelationshipEditorDialog` (670), `MilkdownEditor` (756), `AssetLightbox` (531), `BatchGeocodePanel` (645), `FanChartPanel` (804), `PedigreePanel` (913). Seams need hand-splitting.
- [ ] Split `PersonDetailPage` (into IdentityPanel, TimelinePanel, ContextPanel), `StoryDetailPage` and `AssetsPage`.
- [ ] Acknowledgements page/section.

### Backlog: CI, distribution, publishing

- [ ] Block merges on tests and other rules once the repo is public (lint already runs in CI).
- [ ] Lightweight data hosting (Google Drive?) and how mobile would use it.

### Backlog: Next level

- [ ] Audio and video assets.
- [ ] CLI plus an agent skill to query the tree.
