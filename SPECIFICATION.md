# **LegacyGraph: Master Technical Specification (v5.0)**

---

## **1. Executive Summary & Core Axioms**

LegacyGraph is a self-hosted genealogy platform. It rejects proprietary database "lock-in", treating family history as a durable, version-controlled, human-readable file system.

### **1.1 Core Axioms**

1.  **The "Notepad" Rule**: The database **IS** the file system. A user must be able to navigate, read, and understand their entire family history using only a basic text editor (VS Code, Notepad). The application is an _enhancer_, not a gatekeeper.
2.  **Git is the Undo Button**: Every save action in the UI is captured by Git. This is not just backup — it is a first-class, actionable history layer:
    - Every write is debounced into an atomic commit with a **semantic message** (`"Add person: Johann Bach (1685)"`, not `"Update 1 files"`). See Section 7.1.
    - The **commit history is surfaced in the app** as a paginated audit log — browse what changed and when without leaving LegacyGraph.
    - Users can **restore to any point** (full repo or single person) from within the app. Single-person restore creates a safe new forward commit. Full-repo restore uses `git.checkout` and automatically rebuilds the graph. See Section 7.2.
3.  **Event-Sourced Truth**: Relationships (Spouse) are computed from Events (Marriage - Divorce), not stored as static fields.
4.  **Local-First Security**: Authentication is local. No cloud dependencies.
5.  **Data Density**: The UI prioritizes information density over whitespace (VS Code aesthetic).

### **1.2 Rules of Engagement**

*   **Spec First**: Before any code is checked in for subsequent phases of implementation, this spec document must be updated and kept up to date. Discrepancies between Spec and Code are treated as critical bugs.
*   **Test-Driven Design (TDD) IS MANDATORY**: You must write a failing test case before writing any implementation code. This ensures all logic is verifiable and requirements are explicitly understood before coding.
*   **Hybrid Hydration**: We use "Nuclear" hydration (reload all) on boot for safety, accelerated by a **Tiered Cache** (see Section 2.3), and **Granular Hot-Patching** with diff-based edge reconciliation during live updates for sub-100ms feedback.

---

## **2. System Architecture: The "Dual-Head" Pattern**

### **2.1 Head 1: The Source of Truth (Persistence)**

- **Storage**: Local File System.
- **Format**:
  - **Data**: YAML (`/people/*.yaml`) - Structured Person Data.
  - **Narrative**: Markdown (`/stories/*.md`) - Rich text stories/articles.
  - **Media**: Binary (`/assets/*`) - JPG, PNG, WEBP, PDF, MP4.
  - **Meta**: Indices (`/_meta/*.yaml`) - Global configuration and caches.
- **Control**: Hidden `.git` directory managing the entire state.

### **2.2 Head 2: The Experience (Runtime)**

- **Engine**: Node.js (Fastify) + Graphology (In-Memory Graph).
- **Behavior**:
  - **Nuclear Hydration**: On boot, the engine reads **all** files to build the graph in RAM (see 2.3 for scaling strategy).
  - **Hot-Patching**: `@parcel/watcher` watches both `people/` (YAML) and `stories/` (Markdown) directories via native OS APIs (FSEvents on macOS, ReadDirectoryChangesW on Windows, inotify on Linux). Granular handlers (`create`, `update`, `delete`) update/patch specific nodes in <100ms without full reloads. Person edge updates use a **Diff-Based Reconciliation** strategy (see 4.1). Story updates reconcile `mentions` edges and surgically re-index search.
  - **Indexing**: FlexSearch (In-Memory) for full-text search. Loaded from a persistent serialized index on boot when available (see 2.3D), with surgical re-indexing of changed nodes. Incrementally updated during hot-patching. Tracked document IDs use `Set<string>` for O(1) membership checks during hydration and export.
  - **Computed Cache**: Derived relationships (spouses, siblings) are pre-computed and stored as volatile `_computed` attributes on Graphology nodes, invalidated surgically on change events (see 4.1).

### **2.3 Performance Architecture: Tiered Hydration & Scaling**

The Dual-Head pattern is elegant for small to medium datasets but requires deliberate scaling strategies to avoid bottlenecks as the graph grows beyond thousands of nodes.

**A. Tiered Cache Model**

Nuclear Hydration (parsing and Zod-validating every YAML on boot) scales linearly with dataset size. For large datasets (10,000+ people), this blocks the Node.js event loop and delays startup.

- **Binary Cache**: An intermediate serialized cache (JSON blob at `/_meta/.graph-cache.json`) sits between YAML files and the Graphology runtime. On boot, the engine checks if the cache exists and is fresh.
- **Incremental Rebuild**: The cache stores the `mtime` (last modified time) of every source YAML file. On boot, only files whose `mtime` is newer than the cached entry are re-parsed from YAML. All other nodes load directly from the pre-validated cache.
- **Cache Invalidation**: The cache is considered stale and triggers full Nuclear Hydration when: (a) the cache file is missing, (b) the `spec_version` in the cache header does not match the current schema version, or (c) the user explicitly requests a full rebuild via the API. `CACHE_SPEC_VERSION` (`src/core/GraphCache.ts`, shared by the search index cache) is bumped whenever what the caches hold changes: `5.1` because older caches dropped a person's `private` flag (§6.14) and indexed mention ids; `5.2` because older ones hold impossible parents (§4.1).

**B. Memory Budget & Scaling Ceiling (Slim Node Strategy)**

Graphology and FlexSearch run entirely in memory. While 10,000 nodes is trivial (~50MB), 100,000 nodes with rich Markdown scrapbooks and extensive FlexSearch indices can push Node.js toward the default V8 heap limit (~1.5–2GB). If 50,000 users have 2KB of markdown notes each, that is ~100MB of raw text sitting idle in the V8 heap until a detail page is opened.

- **Slim Node Principle**: The in-memory Graphology runtime stores **only the fields required for graph traversal, search indexing, and computed relationships**. Heavy payload fields — `scrapbook_md` (free-form Markdown) and `_gedcom` (loss-prevention data) — are **stripped from the in-memory `data` attribute** during hydration and hot-patching. This applies to both the Graphology node and the binary cache.
- **Lazy Loading**: When `GET /api/people/:id` is called, the server reads the source YAML file from disk to retrieve `scrapbook_md` and `_gedcom`, then merges them into the response. This is a single async `fs.readFile` + YAML parse — negligible latency for a detail-page request, but it keeps ~100MB+ of idle text out of the V8 heap.
- **What Stays In Memory**: `id`, `version`, `created`, `last_modified`, `names`, `sex`, `tags`, `relationships`, `events`, `assets`, and the volatile `_computed` cache. These fields are sufficient for graph traversal, edge reconciliation, search indexing, timeline slicing, and computed relationship derivation.
- **Monitoring**: `GET /system/status` exposes `heapUsedMB` / `heapTotalMB` (from `process.memoryUsage()`), `heapLimitMB` (V8 `heap_size_limit`) and `heapWarning` (used > 75% of the limit) so operators can monitor runtime memory consumption (Phase 5.8).
- **Scaling Ceiling**: With the Slim Node Strategy, the architecture comfortably serves datasets up to ~100,000 nodes within default V8 memory. Beyond that, further evolution (LRU eviction of event arrays, graph partitioning) would be needed — but this is well beyond typical genealogy datasets.

**C. Worker Thread Hydration**

Hydration is offloaded from the main event loop via `worker_threads`, allowing the Fastify server to start immediately and serve health checks while data is being loaded. This applies to **all** dataset sizes — even for modest datasets it ensures the server is never unresponsive during startup.

- **Strategy**: Use Node.js `worker_threads` to perform YAML parsing, Zod validation, and story loading in a background thread. The main thread remains responsive and serves `GET /system/status` with `hydrationState: "loading"` to clients.
- **503 During Loading**: While hydration is in progress, all API endpoints except `GET /system/status`, `GET /system/hydration/stream`, and auth endpoints (`POST /auth/login`, `POST /auth/logout`) return `503 Service Unavailable` with `{ error: "Graph is loading", code: "HYDRATION_IN_PROGRESS" }`.
- **Cache-Aware**: The worker performs the tiered cache comparison (Section 2.3A) internally — only stale files are re-parsed from YAML. Both full nuclear and incremental paths run inside the worker.
- **Handoff**: The worker serializes the validated node map, story list, and mtime entries back to the main thread via `postMessage` (structured clone). The main thread then performs the final Graphology graph construction, edge building, search indexing, and `_computed` relationship computation (which is fast, as it's just inserting pre-validated data).
- **Progress Reporting**: The worker emits `{ type: 'progress', phase, loaded, total, percent }` events via `parentPort.postMessage()` during file processing (every 50 files). The `GraphEngine` (which extends `EventEmitter`) relays these as `hydration:progress` events, emitting `hydration:complete` with `{ nodeCount, edgeCount, elapsedMs }` when finished. This feeds the SSE endpoint (`GET /system/hydration/stream`) for frontend progress display.
- **Fallback**: If the worker thread fails (e.g., crash, unhandled error), the engine automatically falls back to inline hydration on the main thread to guarantee startup.
- **Scope**: Worker Thread hydration is the **default boot strategy** (`hydrateInBackground()`). The inline `hydrate()` method is retained as a synchronous alternative for testing and simple usage. The BootLoader logic remains identical; only its execution context changes.

**D. Search Index Persistence**

FlexSearch indices are fully rebuilt from the graph during hydration. While the worker thread and `mtime` cache bypass YAML parsing, tokenizing and building a FlexSearch index for 50,000+ nodes on every boot is heavy CPU work that adds avoidable startup latency.

- **Serialization**: FlexSearch supports exporting and importing its compiled index. After hydration completes (and after any incremental hot-patch), the `SearchService` serializes its person index, story index, and place map to disk at `/_meta/.search-index.json`.
- **Incremental Boot**: On startup, if `/_meta/.search-index.json` exists and its `spec_version` matches the current schema version, the `SearchService` imports the pre-compiled index directly. Only nodes whose `mtime` changed (as determined by the tiered cache comparison in Section 2.3A) are surgically re-indexed — removed from the loaded index and re-added with fresh data.
- **Cache Invalidation**: The search index cache is invalidated (full rebuild triggered) when: (a) the file is missing, (b) `spec_version` mismatches, (c) JSON is corrupt, or (d) the user triggers `POST /system/rebuild`.
- **Storage Format**: `{ spec_version: string, exportedAt: string, personIndex: FlexSearchExport, storyIndex: FlexSearchExport, placeMap: Array<[string, string[]]> }`.
- **Hot-Patch Persistence**: After incremental hot-patch updates to the index (via `indexPerson()` / `removePerson()`), the updated index is re-serialized to disk on a debounced timer (same cadence as the graph cache write) to keep the on-disk index fresh without excessive I/O.

---

## **3. Data Layer Specification**

All data ingestion must pass strict Zod schemas. This ensures data integrity before it enters the runtime graph.

### **3.1 Person Schema (`/people/*.yaml`)**

**File Naming**: `[id].yaml` — the filename always mirrors the record's `id` field.

**ID Format**: Human-readable, globally unique. Structure: `N_[first]-[last]-[birthyear]-[place]-[nanoid8]`

- Example: `N_Johann-Bach-1685-Eisenach-7x9aZ2Kp.yaml`
- Components derived from the person's primary name, birth event year, and birth event location at creation time.
- Slugified: lowercase, spaces → hyphens, diacritics stripped (NFD normalization), non-alphanumeric removed. Variable prefix truncated to 24 chars.
- Components are optional — if unavailable, omitted. Minimum: `N_[nanoid8]`.
- The 8-character nanoid suffix guarantees global uniqueness even when two people share identical name and birth details.
- Old `N_[nanoid]`-format IDs remain valid (no forced migration).

**Auto-ID for Externally Dropped Files**: When the file watcher detects a new `.yaml` file missing the `id` field:
1. Parse and validate the file against a relaxed `PersonSchema` (allowing absent `id`).
2. Generate a new human-readable ID from available name + birth data.
3. Write the `id` field into the YAML in-place (at the top of the document).
4. Rename the file to `[new-id].yaml`.
5. Register both the old and new file paths in the write-origin set to suppress redundant hot-patch events.
6. Proceed with normal hot-patch processing for the renamed file.

| Field           | Type          | Description                                          |
| :-------------- | :------------ | :--------------------------------------------------- |
| `version`       | Literal "5.1" | Schema version for migration safety. Legacy `"5.0"` files are auto-upgraded on read; new fields (`end_date`, `sort_end_date`) default to empty/null. |
| `id`            | String        | Human-readable unique ID. Format: `N_[first]-[last]-[birthyear]-[place]-[nanoid8]`. |
| `created`       | ISO-8601      | Timestamp of creation.                               |
| `last_modified` | ISO-8601      | Timestamp of last edit.                              |
| `names`         | Array         | List of name objects.                                |
| `sex`           | Enum          | `M`, `F`, `I` (Intersex), `U` (Unknown).             |
| `tags`          | Array<String> | User-defined tags (e.g., "Civil War", "Immigrant").  |
| `private`       | Boolean       | Optional, `false` when absent. If `true`, the person is hidden from guests (see Section 6.14). |
| `relationships` | Object        | Stores **ONLY** upstream parents.                    |
| `events`        | Array         | Chronological life events (See 3.2).                 |
| `assets`        | Array<String> | Filenames of associated media. First item is Avatar. |
| `scrapbook_md`  | String        | Free-form Markdown for unstructured notes/scrapbook. |
| `_gedcom`       | Object        | Preserved unmapped tags from GEDCOM import.          |

**Detailed Schema Definition (Zod Notation):**

```typescript
{
  names: [{
    first: string,
    last: string,
    nickname?: string,
    primary?: boolean
  }],
  relationships: {
    parents: [{
      id: string, // Reference to Person ID
      type: "biological" | "adopted" | "step" | "foster"
    }]
  }
}
```

### **3.2 Event Architecture**

Events are typed objects acting as state reducers. They determine the "current status" of a person (especially for marriages).

**Base Event Fields**:

- `id`: String (NanoID).
- `date`: String (Fuzzy, e.g., "Bet. 1900 and 1910").
- `sort_date`: String (ISO-8601 strict: `YYYY-MM-DD`). Used for chronological ordering.
- `end_date`: String (Fuzzy, e.g., "1920"). Empty when the event is a point in time. Populated for spans like residence, occupation, military service.
- `sort_end_date`: String (ISO-8601) | null. End of range for span events. Must be ≥ `sort_date`. GEDCOM `BET … AND …` and `FROM … TO …` populate this on import; otherwise null.
- `location`: Place Object (Optional). See Section 3.4. Backward-compatible: bare strings are auto-coerced to `{ name: string }` at parse time.
- `description`: String (Markdown supported, Optional).
- `assets`: Array<String> (Filenames).

**Supported Event Types**:

| Type               | Computed Logic / Extra Fields                                                         |
| :----------------- | :------------------------------------------------------------------------------------ |
| `birth`            | Defines start of timeline.                                                            |
| `death`            | Defines end of timeline. Field: `cause` (string).                                     |
| `marriage`         | Links two people. Fields: `partner_id` (string), `status` (married/divorced/widowed). |
| `divorce`          | Terminates a marriage. Field: `partner_id` (string).                                  |
| `engagement`       | Pre-marriage partnership. Field: `partner_id` (string).                               |
| `residence`        | Location history.                                                                     |
| `census`           | Census record. Field: `household_id` (string).                                        |
| `occupation`       | Work history. Fields: `title`, `organization`.                                        |
| `education`        | Academic history. Fields: `institution`, `degree`.                                    |
| `military_service` | Military service record. Fields: `branch`, `rank`.                                    |
| `immigration`      | Immigration record. Location is the destination.                                      |
| `emigration`       | Emigration record. Location is the origin.                                            |
| `adoption`         | Adoption event.                                                                       |
| `baptism`          | Religious event.                                                                      |
| `burial`           | Final resting place.                                                                  |
| `generic`          | Custom events. Field: `title`.                                                        |

### **3.3 Asset Metadata (`/_meta/assets.yaml`)**

Metadata cache for binary assets, indexed by filename.

- **Structure**: Map of `Filename -> Metadata`.
- **Metadata**:
  - `id`: NanoID.
  - `description`: String. (Legacy `caption` fields auto-migrated via Zod `.transform()`.)
  - `date_taken`: ISO-8601.
  - `location`: String.
  - `type`: `image | video | pdf`.
- **Single source of truth**: Person-asset associations live exclusively in `person.assets[]`. The asset metadata index does **not** track `tagged_people` — that field was removed in Phase 5.4b.

### **3.4 Place Schema & Geo-tagging**

Event locations are structured objects rather than freeform strings, enabling map visualization, validated place names, and historical name resolution.

**Place Object** (Zod schema in `src/schemas/EventSchema.ts`):

```typescript
{
  name: string;            // Display name (user's original input or modern equivalent)
  historicalName?: string; // Original historical name if name was resolved to modern form
  lat?: number;            // WGS84 latitude (-90 to +90)
  lng?: number;            // WGS84 longitude (-180 to +180)
  countryCode?: string;    // ISO 3166-1 alpha-2 (e.g., "DE", "GB")
  resolvedAt?: string;     // ISO-8601 timestamp of last successful geocode resolution
}
```

**Backward Compatibility**: During hydration, bare string `location` fields are transparently coerced to `{ name: locationString }` in memory. No YAML rewrite is performed — migration is lossless and silent.

**Geocoding Service** (`src/core/GeocodingService.ts`):

- **Provider**: Offline GeoNames SQLite database (`~/.legacy-graph/geonames.db`). Built via `npm run geonames:build`. No network calls at runtime.
- **GeonamesDb** (`src/core/GeonamesDb.ts`): Read-only SQLite wrapper. Forward search via FTS5 (`searchByName`, `searchFiltered`). Reverse geocoding via spatial index (`reverseGeocode` — two-tier radius, cosine-corrected distance).
- **Caching**: Results cached in `/_meta/.geocode-cache.json` (keyed by normalized place name) to avoid redundant DB queries across sessions. In-memory cache layer on top.
- **Fallback**: If DB is missing or place not found, the Place object is stored with only `name` populated.
- **`resolve(name: string): Promise<Place>`**: Primary public method. Returns cached result if available, otherwise queries GeonamesDb.
- **`search(query: string): Promise<Place[]>`**: Type-ahead search. Parses comma-separated qualifiers for genealogy-style place strings (e.g., "Mountain, Grizzly Flats, CA").
- **`reverseGeocode(lat, lng): Place | null`**: Spatial lookup for EXIF GPS coordinates. Used by `reverseGeocodeExifGps()` in `src/core/assetMetaUtils.ts` during asset uploads.
- **Graceful degradation**: If DB is missing, search returns empty, reverse geocode returns null. No errors thrown.

**New API Endpoints**:

- `GET /api/places/search?q=...` — Returns top 5 geocoded Place candidates for a query string. Used for type-ahead autocomplete in the Event Editor location field.
- `POST /api/places/resolve` — Body: `{ name: string }`. Resolves and caches a specific place. Returns the Place object.

---

## **4. Core Logic & Algorithms (The Brain)**

### **4.0 BootLoader & Integrity**

- **Responsibility**: Loads YAML files from disk.
- **Validation**:
  - **Schema**: Validates against Zod Schemas.
  - **Asset Integrity**: Verifies existence of files referenced in `assets` array. Logs warnings for missing files.

### **4.1 The Graph Engine (Runtime)**

- **Library**: `graphology`.
- **Graph Type**: Directed MultiGraph.
- **Nodes**: `Person`, `Story`.
- **Edges**:
  - `child_of`: From Person -> Parent.
  - `mentions`: From Story -> Person.

**Computed Relationships (Runtime)**:
These are **NOT** stored in YAML. They are derived via graph traversal and cached in volatile `_computed` node attributes.

1.  **Siblings**: `getSiblings(id)`.
    - Logic: Find parents -> Find all children of parents -> Filter `self`.
2.  **Spouses** (the "Henry VIII Algorithm"): `getAllSpouses(id)`, `getCurrentSpouse(id)`.
    - **Both partners' events count.** A couple's history is the `marriage` and `divorce` events of either person that name the other, so a marriage only one file holds (a hand edit, or one saved before §5.5 "Couple events") shows under Spouses on both pages. Without any marriage event they are not a couple.
    - **Order**: by `sort_date`. An undated marriage comes before the couple's dated divorce, and an undated divorce after every marriage.
    - **Status of a couple**, the first that applies: `divorced` if a `divorce` follows their last marriage, or that marriage has `status: divorced` (a divorce known of without its own event) in either copy, also when their dates differ; `widowed` if either partner has a `death` event, or their last marriage has `status: widowed`; else `married`. Marrying again after a divorce makes them `married` again.
    - **`allSpouses`**: by the date of the latest dated marriage (`sortDate`, `null` when none has a date), undated first. **`currentSpouse`**: the last of them whose status isn't `divorced`.
    - **One rule everywhere**: `_computed`, the edges of `GET /api/graph` and the family count of `GET /api/stats` use this. Partners who don't exist (deleted, or a wrong id in a file) and a person named as their own partner are left out of all three; the event itself stays in the file and the timeline.
3.  **Impossible parents** (`dropImpossibleParents`): a person listed as their own parent, and a parent listed twice (the first entry is kept), are dropped when a file is read, with a warning in the server log, so the next save of that person cleans the file. GEDCOM import never creates either.

**Graph-Level Memoization (`_computed` Cache)**:

Executing the Henry VIII traversal and sibling lookups on every API request degrades read performance. Instead, computed relationships are pre-calculated and cached:

- **Storage**: Each Graphology node carries a volatile `_computed` attribute (never serialized to YAML or the binary cache). Structure:
  ```typescript
  _computed: {
    currentSpouse: { id: string; status: "married" | "widowed" } | null; // see Spouses above
    siblings: string[];     // Array of Person IDs
    children: string[];     // Array of Person IDs (reverse lookup)
    allSpouses: Array<{ id: string; status: "married" | "divorced" | "widowed"; sortDate: string | null }>;
  }
  ```
- **Population**: `_computed` is populated during hydration, immediately after all nodes and edges are loaded. The `GraphLogic` module exposes a `computeRelationships(nodeId)` function that writes results directly to the node attributes.
- **Invalidation**: When a file-watcher change event fires for a node, the engine recomputes `_computed` for **that node AND all immediate neighbors** (parents, children, spouses). This ensures a marriage event added to Person A also updates Person B's `_computed.currentSpouse`. Partners have no edge in the graph, so an index of who names whom in marriage and divorce events (`src/core/partnerIndex.ts`) finds them, and everyone linked by the old or the new version of the changed person is recomputed, in either direction (a death makes the partner `widowed` at once; a removed marriage leaves both pages).
- **API Reads**: API endpoints read directly from `_computed` — no traversal at request time. This turns O(n) graph walks into O(1) attribute lookups.

**Diff-Based Edge Reconciliation (Hot-Patching)**:

The current hot-patching approach drops all outgoing edges and rebuilds them, which is imprecise and can miss stale incoming edges from neighbors.

- **Strategy**: When a YAML file changes, the engine compares the **old** parsed state (retained in memory from the previous hydration) against the **new** parsed state.
- **Reconciliation Steps**:
  1.  **Diff `relationships.parents`**: Compute the set difference between old and new parent IDs. Remove edges for dropped parents; add edges for new parents.
- **Neighbor Cascade**: After reconciling edges for the changed node, trigger `_computed` invalidation (see above) for all affected neighbors.
- **Fallback**: If the diff produces an inconsistent state (e.g., orphaned edges detected), fall back to a targeted "mini-hydration" that drops and rebuilds all edges for the affected node and its immediate neighborhood.

**Unified Write Side-Effects (`applyWriteSideEffects`)**:

All mutation paths — API write handlers and file watcher hot-patching — converge on a single `GraphEngine.applyWriteSideEffects(id, oldSlim, newSlim, bio)` method. This ensures consistency regardless of how a person is created or modified:

1.  **Edge Reconciliation**: If `oldSlim` is non-null, runs diff-based edge reconciliation (see above). If null (new node), adds all parent edges.
2.  **Search Indexing**: Calls `searchService.indexPerson(newSlim, bio)`.
3.  **`_computed` Invalidation**: Calls `invalidateComputed(graph, id)` for the node and all its neighbors.

The file watcher's `handleFileUpdate()` parses the YAML, updates the graph node, then calls `applyWriteSideEffects()`. API handlers (`POST /people`, `PUT /people/:id`) do the same after writing to disk. This eliminates the previous inconsistency where API-created persons were invisible to search and had no computed relationships.

**Story Hot-Patching**:

The file watcher monitors `stories/` for Markdown changes in addition to `people/` for YAML. Story handlers mirror the person hot-patch pipeline:

- **`handleStoryUpdate(filePath)`**: Parses the Markdown file (frontmatter via `gray-matter`, mentions via remark AST walk for `@N_xxx` and `[[N_xxx]]` patterns), adds/updates the story node in the graph (type: `story`), reconciles `mentions` edges to referenced persons, indexes in search via `indexStory()`, and invalidates `_computed` for mentioned persons (timeline changes).
- **`handleStoryRemove(filePath)`**: Drops the story node and all its edges from the graph, removes from the search index, and invalidates `_computed` for previously-mentioned persons.
- **Self-Write Dedup**: Story handlers also check the write-origin set, future-proofing for API-initiated story writes (Phase 5.1).

**Write-Event Deduplication (Self-Write Ignore)**:

When the API writes a file to disk (via `TransactionManager.writeFile()`), the `@parcel/watcher` file watcher detects the change and triggers the hot-patch handler, causing the engine to diff and reconcile edges for an update *it just made*. This is wasted CPU and can cause subtle race conditions during rapid edits.

- **Mechanism**: The `GraphEngine` maintains a transient **write-origin set** (`Set<string>`) of file paths that were written by the application itself (not by an external editor). When `TransactionManager.writeFile()` completes a disk write, it registers the absolute file path with the `GraphEngine`'s write-origin set.
- **Watcher Check**: When the file watcher fires an event, the hot-patch handler checks the write-origin set first. If the file path is present, the event is **consumed** (removed from the set) and the hot-patch is skipped — the graph is already up-to-date from the API handler that initiated the write.
- **External Edits Pass Through**: Changes made by a user editing YAML/Markdown in VS Code, or by `git checkout`, are not registered in the write-origin set and are processed normally by the hot-patch pipeline.
- **TTL Safety**: Entries in the write-origin set expire after 10 seconds to prevent memory leaks if a watcher event is lost or delayed. The TTL is conservative — `@parcel/watcher` typically fires within milliseconds.
- **File Watcher Circuit Breaker**: If the watcher fires a massive localized burst of events (e.g., >50 events in 500ms from `git checkout` or bulk find-and-replace), this indicates a "Massive External Edit". In this state, granular hot-patching is **suspended**. The system transitions `hydrationState` to `"loading"`, ignores further burst events, and triggers a background re-hydration (`hydrateInBackground()`) to rebuild the graph and caches cleanly without starving the Node.js event loop.

### **4.2 Timeline Slicer**

Pre-computes the "Integrated Feed" for the UI Person Detail page.

- **Input**: Person ID, optional pagination params (`limit`, `offset`).
- **Process**:
  1.  **Collection**: Merge Person Events + Story Mentions (Stories mentioning this person).
  2.  **Partition**: Split items into `datedItems` (have `sort_date`) and `undatedItems` (no `sort_date`).
  3.  **Sort dated items**: Strict sort by `sort_date` ascending.
  4.  **Gap Detection**: Iterate sorted dated list. If `Item[i+1].year - Item[i].year > 10`, insert a `Gap` object: `{ type: 'gap', years: diff }`.
  5.  **Assemble**: If any undated items exist, prepend `{ type: 'unknown_date_header' }` followed by all undated items before the dated+gap stream. This ensures undated events are visible at the top, not lost at the bottom.
  6.  **Pagination**: Apply `offset` and `limit` to the final combined array. Return `totalCount` alongside the page slice.
- **Output**: `{ items: Array<Event | Story | Gap | UnknownDateHeader>, totalCount: number, offset: number, limit: number }`.
- **`UnknownDateHeader`**: `{ type: 'unknown_date_header' }` — rendered as a section divider "Undated Events" in the UI.

### **4.3 GEDCOM Engine**

- **Logic**:
  - **Import**: Stream Read -> Parse 5.5.1/7.0 -> Map Tags to Legacy Schemas -> Write YAMLs.
  - **Robustness Rules**:
    - **Date Parsing**: **MUST** use the shared `DateParser` utility (`src/utils/DateParser.ts`). Supports standard formats (`DD MMM YYYY`, `MMM YYYY`, `YYYY`) and modifiers (`ABT`, `EST`, `CAL`, `BEF`, `AFT`, `BET`, `FROM`/`TO`). Invalid dates fallback to standard ISO default.
    - **Relationships**: Must fully reconstruct parent-child links AND spouse links.
      - Iterate `FAM` records.
      - Map `HUSB` -> Father, `WIFE` -> Mother.
      - Iterate `CHIL` children.
      - Update Child's `relationships.parents` array with Father and Mother IDs.
      - **Spouse Linking**: When a `FAM` record contains both `HUSB` and `WIFE`, marriage events **must** be created on both persons regardless of whether a `MARR` sub-record is present. If no marriage date/place is available, create the event with `date: ""` and `sort_date: ""`. Never silently drop a spouse relationship because the marriage record lacks date information.
  - **Export**: Walk Graph -> Serialize to strict GEDCOM 5.5.1 (`GedcomExporter`, `src/core/gedcom/Export.ts`), served by `GET /api/export/gedcom` (§5.3, which lists what is and is not exported).
    - **Records**: a header (`HEAD` with `SOUR`, `GEDC` 5.5.1 `LINEAGE-LINKED`, `CHAR UTF-8`, `DATE` as a GEDCOM date such as `13 DEC 2026` (UTC), and `SUBM` pointing to the one submitter record `@SUBM1@`, `NAME LegacyGraph`), then every `INDI`, every `FAM`, and `TRLR`.
    - **Families**: one `FAM` per pair of parents (from `relationships.parents`, with a `CHIL` per child) and per couple with `marriage` / `divorce` events (`MARR`, `DIV`); a couple that is both shares one record. A child's parents go two to a family in the order listed, so a third parent (e.g. an adoptive parent beside two biological ones) is in a family of their own. A man and anyone else: the man is `HUSB`; a woman and anyone else: the woman is `WIFE`; otherwise (two partners of the same sex, or neither male nor female) the first by id is `HUSB`; a lone parent is `WIFE` if female, else `HUSB`. Each person lists their families as `FAMC` (child) and `FAMS` (partner). Only people in the export are referenced: a parent or partner id with no person (a file that failed validation, a hand edit) is left out. Family xrefs are `@F1@`, `@F2@`, … in output order.
    - **Values**: `@` in a value is written `@@`, and import reads `@@` back as `@`. Notes (`scrapbook_md`, the detail `NOTE`s under events) and `_gedcom` values keep their line breaks as `CONT` lines and are split onto `CONC` lines past 200 characters (GEDCOM's 255-character line limit); import joins them back exactly, keeping indentation and spaces. Every other value (names, dates, places, addresses, `CAUS`, `OCCU`, `EDUC`, `TYPE`) is one line: line breaks become spaces and it is cut at 200 characters (90 for each name part; a `/` in a name becomes a space, as `NAME` has no escape for it). A split or cut never falls inside an emoji (surrogate pair) or an escaped `@@`.
    - **Cost**: linear in people and relationships (people and families are looked up by id, not searched).
  - **Loss Prevention**: Unhandled tags go into `Person._gedcom`.

---

## **5. API Specification (Head 2 Server)**

**Framework**: Fastify (plugin-based route architecture).
**Base URL**: `/api`.
**Errors**: Standard JSON: `{ error: string, code: string, details?: any }`.
**Path Safety**: Any client-supplied value that becomes a file name under the data directory — story `:id`, asset `:filename` (route param or request body), and asset names read from `person.assets[]` or story frontmatter `assets` — must be a single path segment: non-empty, not `.` or `..`, and free of `/`, `\` and NUL. Route params are URL-decoded, so `..%2F` counts as `../`. Unsafe route params return the endpoint's usual `404` (`STORY_NOT_FOUND` / `ASSET_NOT_FOUND`); an unsafe body `filename` returns `400 VALIDATION_ERROR`; unsafe stored asset names are never unlinked. As defense in depth, `TransactionManager` rejects any write, track or remove whose path resolves outside the data directory.

**Route Plugin Architecture**: The server is decomposed into Fastify route plugins (`src/api/routes/`): `people.ts`, `stories.ts`, `assets.ts`, `system.ts`, `search.ts`, `auth.ts`, `gedcom.ts`. Shared services (`GraphEngine`, `TransactionManager`, `AuthConfig`) are bound to the Fastify instance via `server.decorate('appServices', ...)` — eliminating module-level singletons and ensuring clean lifecycle management across test runs. The server orchestrator (`server.ts`) handles only plugin registration, Fastify decoration, and lifecycle hooks (~95 lines).

### **5.1 Entity Endpoints**

- `GET /api/people`: Returns a paginated list of all people (`SlimPersonSummary[]`).
  - **Query**: `?limit=50&offset=0&sort=last_modified&order=desc`.
  - **Sort**: `last_modified` (the default, also for an unknown value), `name` (last name then first, a single name by itself), `birthDate`, `deathDate` (by the event's `sort_date`, not the date as written), `tags` (alphabetically, in the order they are shown) or `assetCount`; `order` is `asc` or `desc` (the default). Names and tags ignore case and accents. People without a value come last in either direction, and ties are in name order, then by id, so pages neither repeat nor miss anyone.
- `GET /api/people/:id`: Returns hydrated Person object (Schema Data + Computed Relations + Timeline).
  - **Query**: `?timeline_limit=50&timeline_offset=0` (optional, paginates the embedded timeline).
  - **Lazy Loading**: The `scrapbook_md` and `_gedcom` fields are **not** held in the in-memory graph (see Section 2.3B Slim Node Strategy). When this endpoint is called, the server reads the source YAML file from disk asynchronously, extracts these fields, and merges them into the response alongside the in-memory graph data and `_computed` relationships. This adds negligible latency (~1-5ms for a single file read) while keeping the V8 heap lean.
  - _404_: Person not found.
- `POST /people`: Create new Person.
  - _Body_: Partial Person Schema.
  - _Effect_: Writes new YAML, adds node to graph, applies full write-path side effects (parent edges, search indexing, `_computed` invalidation via `applyWriteSideEffects()`), returns ID. Enqueues change to debounced commit queue (see Section 7.1).
- `PUT /people/:id`: Update Person.
  - _Body_: Partial Person Schema, merged over the current person. `id`, `created` and `version` cannot be changed; the response-only `_version`, `_computed` and `timeline` are ignored, and so is `_gedcom` (GEDCOM import data, not user-editable).
  - _Validation_: The merged person is parsed with `PersonSchema` (`400 VALIDATION_ERROR` when invalid), and the **parsed** result is what gets written and returned: fields the schema does not know (top-level or nested, e.g. in names or events) are dropped, string locations become Place objects, and defaults are filled. `scrapbook_md` keeps its stored value when omitted from the body, `_gedcom` always does, and the file is written in schema field order at version `5.1`. Every person write (PUT, media upload/link/unlink, event media, forced asset deletion, batch geocode apply) goes through the same parse-then-write step.
  - _Unreadable file_: When the person's file can't be read or parsed (the graph still holds the last good data), the stored `scrapbook_md` and `_gedcom` are unknown, so the write is refused with `409 PERSON_FILE_UNREADABLE` and the file is left as it is. The same applies to the other person writes listed above; `DELETE /api/assets/:filename?force=true` refuses before changing anything (`people` lists the unreadable persons), and batch geocode apply skips such persons.
  - _Effect_: Captures old slim data for edge diff, overwrites YAML, applies full write-path side effects (edge reconciliation, search re-indexing, `_computed` invalidation for node + neighbors). Enqueues change to debounced commit queue (see Section 7.1).
  - _Concurrency_: Optional `If-Match`; `409 CONFLICT` when stale. See Section 5.5.
- `PUT /people/:id/media`: Upload asset.
  - _Multipart_: File data.
  - _Effect_: Saves to `/assets`, updates Person YAML `assets` array, invalidates `_computed` for the person.
- `DELETE /people/:id/media/:filename`: Delete asset.
  - _Effect_: Verifies person exists and filename is in `assets[]`. Deletes binary from `/assets/[filename]` (and thumbnail from cache if present). Removes filename from Person YAML `assets[]`, runs `applyWriteSideEffects()`. Returns `204 No Content`.
  - _404_: Person not found, or filename not in person's `assets[]` array.
- `GET /assets/*`: Static Asset Delivery.
  - _Effect_: Serves files from the `/assets` directory. Uses HTTP Range requests for optimal media streaming (MP4) and injects strong caching headers (`Cache-Control: private, max-age=31536000, immutable`: `private` so no shared cache — a proxy or CDN — keeps a family file and hands it to someone not allowed to see it, such as a guest, §6.14) powered by ETag/mtime comparisons to prevent Node event loop blocking.

### **5.2 Search & Discovery**

- `GET /places/search`:
  - **Query**: `?q=string`.
  - **Returns**: Array of up to 5 geocoded `Place` candidates for type-ahead autocomplete. Each: `{ name, historicalName?, lat, lng, countryCode }`.
  - **Engine**: Proxies to `GeocodingService.search()` with caching.
- `POST /places/resolve`:
  - **Body**: `{ name: string }`.
  - **Returns**: Resolved `Place` object (geocoded if possible, `{ name }` fallback).

- `GET /search`:
  - **Query**: `?q=string&limit=50&offset=0`.
  - **Params**:
    - `q` (required): Search query string.
    - `limit` (optional, default `50`, max `200`): Maximum results per category.
    - `offset` (optional, default `0`): Pagination offset per category.
  - **Engine**: FlexSearch.
  - **Returns**: `{ people: [], stories: [], places: [], totalCounts: { people: number, stories: number, places: number } }`.

### **5.3 System Operations**

- `POST /system/snapshot`: Flush pending commits, create a Git Tag. In a repository with no commit yet it first commits `.gitignore` as `Initial commit`, creating it (`# LegacyGraph`) only if missing: an existing `.gitignore` (with the `_meta/auth.yaml` line) is kept as it is.
  - _Body_: `{ name: string, description?: string }`. The annotated tag's message is the `description` (else `"Snapshot: <name>"`) and its tagger is the signed-in user's git identity (§7.1 Commit Author; the server's identity when auth is off). `name` must be a valid git tag name (`git check-ref-format` rules for `refs/tags/<name>`: no `..`, control characters, space, `~^:?*[\`, `@{`, empty or dot-led components, no leading or trailing `/`, no trailing `.` or `.lock`), else `400 INVALID_NAME`; it never becomes a path outside `refs/tags`.
- `GET /system/snapshots`: List all snapshot tags. See Section 7.2.
- `DELETE /system/snapshots/:name`: Delete a snapshot tag. Auth required. See Section 7.2.
- `GET /system/git-status`: Git status including pending file list. See Section 7.2.
- `POST /system/commit`: Flush pending writes immediately; optional message override. See Section 7.2.
- `GET /system/git-log`: Paginated commit history. See Section 7.2.
- `GET /system/git-log/:hash`: Single commit detail with file diffs. See Section 7.2.
- `POST /system/restore`: Full-repo or single-person restore. See Section 7.2.
- `POST /system/branch`: Start a branch at HEAD and switch to it. See Section 7.2.
- `POST /import/gedcom`: Bulk Import.
  - _Warning_: Destructive. Wipes current data directory (except `.git`).
- `GET /api/export/gedcom`: Download the whole tree as one GEDCOM 5.5.1 file (route in `src/api/routes/gedcom.ts`, serializer `GedcomExporter`, §4.3).
  - _Role_: `viewer` (the `GET` default, §7.3), so every signed-in user may export, and with auth off everyone may. **Not a guest route**: a guest gets `401 UNAUTHORIZED` (§6.14). A guest may browse public people one response at a time, each redacted; a single file of the tree is a copy to take away, so it needs a login.
  - _Private people_: everyone who may export already sees private people (§6.14), so they are exported, and nothing from `src/core/privacy.ts` is applied. Each private person is marked `1 RESN privacy`; import maps `RESN privacy` back to `private: true` (any other `RESN` value stays in `_gedcom`, and a stored `_gedcom.RESN` is not written twice for a private person). Anyone sharing the file should know it holds private people: the Settings button says so.
  - _Response_: `200`, `Content-Type: application/x-gedcom; charset=utf-8`, `Content-Disposition: attachment; filename="legacy-graph-YYYY-MM-DD.ged"` (the server's UTC date), `Cache-Control: no-store`. The body is UTF-8 without a byte-order mark, with `\n` line ends, header `1 CHAR UTF-8`, and ends with `0 TRLR`. It is compressed (br/gzip) when the client accepts it, like every response.
  - _Hydration_: behind the 503 loading gate (§2.3C): `503` while the graph is loading, so an export never misses people.
  - _Source_: the graph's person nodes, ordered by id so the same tree gives the same file (bar the header date). `scrapbook_md` and `_gedcom` are not in the graph (§2.3B) and are read from each person's file as `GET /api/people/:id` does (`loadFullPerson`); a person whose file cannot be read is exported without them, and a person deleted while the export runs is left out. Edits not yet committed to git are included (the graph already holds them).
  - _Size_: built in memory as one string, not streamed. With synthetic data (`npm run generate:synthetic-data -- --count 50000`) the file is ~15 MB (~300 bytes a person) and the export takes about 1.2 s, mostly reading the person files (serializing takes ~0.15 s); a string that size is no strain on the heap.
  - _Exported_, per person (`INDI`, xref `@<person id>@`): the primary name (`1 NAME First /Last/`, `2 NICK`), `SEX`, `RESN privacy` when private, events with their `DATE` (the date as written), `PLAC` (the place's name) and `ADDR` (`site_name`): `birth` `BIRT`, `death` `DEAT` (+`CAUS`), `baptism` `CHR`, `burial` `BURI`, `census` `CENS`, `residence` `RESI`, `occupation` `OCCU <title>`, `education` `EDUC <institution>`, `emigration` `EMIG`, `immigration` `IMMI`, `adoption` `ADOP`, and `engagement`, `military_service` and `generic` as `EVEN` + `TYPE` (occupation organization, education degree and military branch/rank as `NOTE`s); `scrapbook_md` as one `NOTE`, as written; every `_gedcom` entry whose key is a valid tag (letters, digits and `_`, up to 31) and whose value is text, a number or yes/no, as `1 <TAG> <value>` (other entries, such as batch geocoding's `original_locations` object, are app data and are left out); then `FAMC` / `FAMS`. Families as in §4.3: parents and children, and marriages and divorces with their date and place, from which spouses are computed again on import (Henry VIII Algorithm, §4.1).
  - _Round trip_ (export, then import): people with their primary names, sex, privacy, events (dates, places by name, `site_name`, occupation title, education institution), scrapbook (with its indentation), parents (a third parent too), marriages, divorces and `_gedcom` tags (long and multi-line values too) come back. Text cut or joined onto one line on export (see §4.3 Values) comes back that way. Import gives every person a new id (§3.1). Written but not read back by import: nicknames (`NICK`), death cause (`CAUS`) and the detail `NOTE`s under events; `engagement` and `military_service` come back as `generic` events titled "Engagement" / "Military Service". Import makes any two parents of a common child a married couple (§4.3 Spouse Linking), so a pair of parents with no marriage event comes back married, without a date.
  - _Not exported_ (deliberately): stories (Markdown files with their own frontmatter; they stay in the data folder and its git history), asset files and links (no `OBJE`: the files stay in `assets/`, and GEDCOM readers cannot use the paths), alternate names, tags, avatar crops, place coordinates and GeoNames ids (only the place name), `sort_date` / `sort_end_date` (derived from the date text again on import), event ids, `partner_id` / `household_id` on events other than marriage and divorce, parent relationship types (`adopted`, `step`, …: every parent comes back `biological`), references to people who are not in the graph, `_gedcom` entries that are not tags with text values, and `last_modified` / `created`. Use the data folder (and `backup/backup.sh`) for a full backup; GEDCOM is for moving a tree to other genealogy software.
- `GET /api/stats`: Returns dashboard statistics (`totalPeople`, `totalFamilies`, `lastModified`).
- `GET /system/status`: Returns runtime health info. **Always available**, even during hydration (see 2.3C).
  - _Returns_: `{ nodeCount: number, edgeCount: number, hydrationState: "ready" | "loading", cacheAge: string | null, heapUsedMB: number, heapTotalMB: number, heapLimitMB: number, heapWarning: boolean, hydrationDurationMs: number | null, cacheHitRatio: number | null }`.
  - _Heap_: megabytes with one decimal. `heapWarning` is `heapUsed / heap_size_limit > 0.75`.
  - _Hydration_: `hydrationDurationMs` is how long the last completed hydration took (null before the first); `cacheHitRatio` is the share (0–1) of person files it took from the graph cache instead of parsing (null before the first hydration or with no person files).
  - _Note_: When `hydrationState` is `"loading"`, `nodeCount` and `edgeCount` are `0` until hydration completes.
  - _Tree size_: the route is public, so with auth on `nodeCount` and `edgeCount` are left out unless the request has a valid session cookie (they include private people and stories, so they would tell a guest how much is hidden, §6.14). The same goes for the counts in the hydration stream's `complete` event; its `progress` events (file counts while loading) are unchanged.
- `GET /system/hydration/stream`: Server-Sent Events (SSE) stream of hydration progress. **Always available**.
  - _Content-Type_: `text/event-stream`.
  - _Events_: `{ event: "progress", data: { phase: string, loaded: number, total: number, percent: number } }`, `{ event: "complete", data: { nodeCount: number, edgeCount: number, elapsedMs: number } }`, `{ event: "error", data: { message: string } }`.
  - _Behavior_: If hydration is already complete when the client connects, immediately sends a `complete` event and closes. During loading, streams periodic `progress` events as the worker processes files, followed by a final `complete` event.
- `POST /system/rebuild`: Force a full Nuclear Hydration, bypassing the tiered cache.
  - _Effect_: Invalidates `/_meta/.graph-cache.json`, re-parses all YAML files, rebuilds graph and search index from scratch.

### **5.4 Authentication**

- `POST /auth/login`: Authenticate user.
  - _Body_: `{ username: string, password: string }`.
  - _Effect_: Validates against `/_meta/auth.yaml` (BCrypt). Returns JWT in HttpOnly Cookie.
  - _401_: Invalid credentials.
  - _429_: More than 10 attempts from one client IP within a minute (successful or not): `{ error, code: "RATE_LIMITED" }`. Keyed per IP, so one attacker cannot lock other users out.
- `POST /auth/logout`: End session.
  - _Effect_: Clears HttpOnly Cookie.
- `GET /auth/session`: Public. Tells the client whether to show the login page.
  - _Response_: `{ authEnabled: boolean, username: string | null, role, guestAccess: boolean, sessionExpired: boolean }`. `authEnabled` is false when there is no `/_meta/auth.yaml`; `username` is null without a valid session cookie; `guestAccess` is whether signed-out visitors may browse as guests (§6.14); `sessionExpired` is true when a session cookie was sent but is no longer valid (expired, revoked, user removed — every guarded request with it gets `401 INVALID_TOKEN`), false otherwise. Answered during hydration (exempt from the 503 gate).
- **Session cookie**: `token`, HttpOnly, `SameSite=Strict`, `Path=/`. `Secure` when the request arrived over HTTPS (`request.protocol`, which honours `X-Forwarded-Proto` only from a `TRUST_PROXY` address) or `NODE_ENV=production`.
- **Auth Guard**: All `/api/*` endpoints except `POST /auth/login`, `GET /auth/session`, `GET /system/status`, and `GET /system/hydration/stream` require a valid JWT, and so does static delivery under `/assets/` (family photos and documents), except that with guest access on (§6.14) a request without a session cookie reaches the guest routes as a read-only guest. The client app shell (see 7.4) is public: it holds no family data and must load to show the login page. The guard, the rate limiter and the 503 gate classify a request by the route the router matched (`request.routeOptions.url`), never by the raw URL: the router percent-decodes paths, so `/%61pi/people` is the `/api/people` route and must be guarded as one.
- **Exposure**: The server listens on `HOST`, default `localhost`. On any non-loopback host (anything but `localhost`, `127.0.0.0/8`, `::1`) it refuses to start without `/_meta/auth.yaml`, unless `ALLOW_UNAUTHENTICATED=true` (another gate, such as Cloudflare Access, restricts who can reach it).
- **CORS**: Same-origin only by default; no `Access-Control-Allow-Origin` is sent. `CORS_ORIGINS` (comma-separated) allowlists origins, with credentials.
- **Rate Limiting**: LegacyGraph must work as a shared, multi-user instance, so every API endpoint is rate-limited: 600 requests per minute by default (`RATE_LIMIT_MAX`; the e2e backend raises it, since the whole suite shares one client IP), keyed by authenticated username, or by client IP when unauthenticated. Exceeding it returns `429 { error, code: "RATE_LIMITED" }`. Static delivery under `/assets/` is exempt. Behind a reverse proxy, `TRUST_PROXY` must be set to the proxy's comma-separated addresses/CIDRs (Fastify `trustProxy`), so the client IP is the real client rather than the proxy, and `X-Forwarded-For` from anyone else is ignored. `true` is accepted but logs a warning at boot: it trusts the header from every client, so a client can rotate a spoofed IP to get a fresh bucket per request. A hop count is rejected at boot, because Fastify fails closed on numeric `trustProxy`, which would silently key everyone by the proxy's IP.

### **5.5 Concurrent Editing (Optimistic Concurrency)**

On a shared instance two people can open the same person or story. Saves must never silently overwrite a change the saver has not seen.

- **Version token**: Every person file (`people/<id>.yaml`, or the file the person was loaded from when its name is not the id; writes go to that same file) and story file (`stories/<id>.md`) has a *version*: the first 20 hex characters of the SHA-256 of the file's bytes on disk. It is computed from the file, never from the in-memory graph, so a hot-patch by the watcher (including a re-read of the server's own write) never changes it, while any real change to the file (an API write, a hand edit, `git` restore) always does. No version is stored in the file.
- **Reads**: `GET /api/people/:id` and `GET /api/stories/:id` return the version as `_version` in the JSON body and as a strong `ETag: "<version>"` header. The body field is authoritative for the client: a reverse proxy that compresses responses (e.g. Cloudflare) may weaken or strip ETags.
- **Conditional writes**: `PUT /api/people/:id` and `PUT /api/stories/:id` accept `If-Match: "<version>"` (quotes and a `W/` prefix are ignored; a comma-separated list matches if any entry matches; `*` matches any existing file).
  - If-Match matches the current version → the write proceeds.
  - If-Match does not match → `409 { error, code: "CONFLICT", current, current_version, modified_by, modified_at }`, nothing is written. `current` is the entity exactly as the `GET` returns it now (with its `_version`); it is omitted when the story's frontmatter does not parse. `current_version` is always present: the file's version, or `null` when the person's file cannot be read.
  - A file that exists but cannot be read has no version: only `If-Match: *` (or no If-Match) matches it. A story PUT whose existing frontmatter does not parse, and whose If-Match matches, returns `400 VALIDATION_ERROR`. `modified_by` is the username of the last API write to the file **if** that write produced the current version and the instance has logins, else `null` (changed outside the app, before a restart, or auth is off). `modified_at` is the person's `last_modified` / the story's `modified_at`.
  - No If-Match → the write proceeds (last write wins). This keeps scripts and older clients working; the LegacyGraph client always sends If-Match on these two endpoints.
  - `_version`, `_computed` and `timeline` in a person `PUT` body are ignored, never written to YAML.
- **Every write reports versions**: Every endpoint that changes a person or story file — `POST /api/people`, `PUT /api/people/:id`, `PUT /api/people/:id/media`, `DELETE /api/people/:id/media/:filename`, `POST /api/people/:id/assets/link`, `DELETE /api/people/:id/assets/link/:filename`, `PUT /api/people/:id/events/:eventId/media`, `POST /api/stories`, `PUT /api/stories/:id`, `PUT /api/stories/:id/media`, `DELETE /api/stories/:id/media/:filename` — responds with `ETag: "<new version>"` and, when it replaced an existing file, `X-Previous-Version: "<version it replaced>"`. Responses that return the full person or story also carry `_version`. With `CORS_ORIGINS`, both headers are exposed (`Access-Control-Expose-Headers`). Endpoints that change other files in bulk (`DELETE /api/assets/:filename?force=true`, `POST /api/geocoding/batch/apply`, GEDCOM import, restore) change versions without reporting them; open editors see a `409` on their next save. `POST /api/geocoding/batch/apply` validates every update's place before writing anything (`400 VALIDATION_ERROR`, nothing written), and gives each event its own copy of the place; a person's graph node changes only after its file is written.
- **Couple events** (`src/core/coupleEvents.ts`, `src/api/personWrites.ts`): a `marriage` or `divorce` event is stored in both partners' files, as GEDCOM import does. The server keeps them in step, so every client, and both editors, get it right:
  - When a request adds, changes or removes such an event, it adds, changes or removes the partner's copy too. Changing `partner_id` removes it from the old partner and adds it to the new one; as when an event is removed, what only the old partner's copy said goes with it (it stays in the git history). This covers `POST /api/people`, `PUT /api/people/:id`, `PUT /api/people/:id/events/:eventId/media`, `DELETE /api/people/:id/assets/link/:filename` and restoring one person (§7.2). Batch geocoding and deleting a file everywhere treat both copies alike without it. Hand edits are not mirrored.
  - **What is entered goes to both copies**: `id`, type, dates, `location`, `site_name`, `status`, `description` and `assets`; only `partner_id` differs. Files on the event are also linked to the partner (`assets[]`), so they show in their gallery; taking a file off the event leaves it there. A private person's are not linked to a public partner this way: they are only on the event, or they would show to guests once taken off the private person. If either partner is private, guests see only the type, status and dates of the event, and none of its files (§6.14).
  - **The partner's copy** is the event that names this person and has the same `id`; else (files from before this rule, and older imports) the one of the same type and date; else the only one of its type left between the two, unless the years of the two (ranges included) don't overlap: those are different marriages. A new event joins a copy only the partner had by the same rule. An event that comes in under a new `id` while the same one goes (restoring a marriage that was entered anew since) counts as a change of it. When it isn't clear which event of the partner is meant, the partner's are left alone.
  - **Copies that differed**: what the change set goes to both. For the rest (the dates together, the place, the site, the status), a gap on one side is filled from the other, and where the two say different things each keeps its own until someone changes that field. No text or file is lost: a different description is added below the other on both, and both get the files of both. An upload or a photo taken off in the open event editor can bring in the partner's text, place or files: the form takes them into the fields the user hasn't changed (a changed description gets the text added below), so the next save doesn't remove them (`takeSaved`).
  - Removing the event removes both copies. The files stay. **Restoring one person** (§7.2) is a change like any other, except that a partner keeps an event it removes from the person when the partner's own file had it at that commit.
  - Both files are written under both people's locks (taken in id order; deleting a person takes theirs too) and are one operation with one commit message, the edited person's. The partner is written first: if a write fails, also partway, both files are put back and the request fails. `If-Match` covers only the person in the URL; the partner is read from their file, not from the graph, so a hand edit not loaded yet is kept, and only the event and `assets[]` change. A partner file that can't be read or isn't a valid person: `409 PERSON_FILE_UNREADABLE`, and nothing is written.
  - The `POST` and `PUT` answers list the partners changed in `_also_changed: string[]` (absent when none), so the client refetches them.
  - Refused with `400 VALIDATION_ERROR`: a partner who doesn't exist, or is the person themself, on an event this request adds or gives another partner (an event already in the file can still be edited); a person as their own parent; the same parent twice.
- **Creating a person**: if writing the new file fails, the person is removed from the graph again, so a failed `POST /api/people` leaves nothing behind.
- **Creating a story is safe to repeat**: `POST /api/stories` takes an optional `create_key` (16 to 100 letters, digits, `-` or `_`, else `400 VALIDATION_ERROR`) that the client makes at random, once per new story, and sends with every try. The first try answers `201`; a later one with the same key makes nothing and answers `200` with that story as it is now, whatever its text, title or the request's are. The key is not stored: the end of the story's id is a hash of the username and the key, so the server knows the story again after a restart, and one user's key never finds another user's story. `DELETE /api/stories/created/:key` deletes the user's story made with the key like `DELETE /api/stories/:id`, and answers `204` also when there is none (never made, or deleted already), for a client that never learned the id. Both hold a lock per key, so requests that arrive together make one story. Without a `create_key`, every request makes a story. If writing the new file fails (a full disk), what reached the disk is removed again and the answer is `500 WRITE_FAILED`, so a failed `POST /api/stories` leaves nothing behind. A failed write of an edit (`PUT /api/stories/:id`) is `500 WRITE_FAILED` too, not a `400`: the client takes a `4xx` to mean that nothing was written.
- **Per-file lock**: Every write to a person or story file runs read → (version check) → merge → write under a lock keyed by the file's relative path, so two concurrent requests for the same file are serialized and the second one sees the first one's result. Deleting a story takes its lock too. Multipart uploads stream the file to `assets/` first and read the person/story only after taking the lock.
- **Client**:
  - **Base version**: The version a save is checked against is the version of the data the user edited from. Long-lived editors (Story Editor, Notebook) capture it when editing starts and do **not** advance it when a background refetch brings in someone else's change. (The Story Editor, with nothing unsaved, starts over from that copy instead: its text, title, date and place, the base version, and what Discard goes back to. With anything unsaved, a photo still uploading included, it takes none of them, and leaving edit mode shows that copy, so the next edit starts from it. Undo never goes back past a copy taken.) They advance it after their own writes in the same tab, including uploads, cover changes and asset removals, using `X-Previous-Version`/`ETag`: the base moves to the new version only when the write's previous version equals the current base. Short-lived editors (name, sex, tags, primary photo, event editor, parent links, set cover) use the cached person's or story's `_version`, since they build their change from the cached data; every own write updates the cached `_version` (`syncCachedVersions`). Flows that fetch another person first and change them (add/remove child, sibling, spouse) use that fetched person's `_version`. Asset link/unlink, uploads and media removal send no `If-Match`: the server applies them to the current file, so they cannot conflict.
  - **Offline**: a write is sent whatever the browser says about the connection (`networkMode: 'always'` for mutations in `main.tsx`), so without one it fails at once and says so, and the form or editor stays usable with what was typed; it never waits unseen to run later. What an optimistic update took away (a photo) is put back. Where a message gives the reason, it is "Can't reach the server. Check your connection and try again." (`failureReason`). In the Story Editor, auto-save tries again when the connection is back.
  - **A new story whose creation got no answer, or a `5xx`,** may be on the server. Every try sends the same `create_key`, so it is made once; when the answer is `200` (made by an earlier try) and the story that comes back is what an earlier try sent, the current text is saved over it, and when it is not, someone else has changed it since and the save conflicts. Discard, and leaving the page, delete it by the key. When that fails, a toast says so and the editor stays open, as for an existing story. A draft that is gone when it is saved (`404`) is made again.
  - **While a Discard or a deletion of a story runs**, nothing typed or added to it is saved, since that could bring back what is being taken away. This holds for the text clean-up after removing a photo too, which waits for the outcome. When it fails, auto-save goes on with what was typed meanwhile, and a photo that was stopped or refused is said to be missing ("Photo not added"). A Discard that fails without an answer may have been done, so the text on screen counts as unsaved and is saved again. A deletion that finds the story gone already (`404`) is done. A deleted story is dropped from the client's cache, so going back to it says it is not found.
  - **Own writes are serialized per entity** in the client, so a save never races the same tab's upload or earlier save.
  - **On 409**: The user's input is never discarded. The cache is updated with `current`, so the page shows the other person's version. The message names who changed it and when (`modified_by` — "someone" or "a change outside the app" when `null` — and `modified_at` relative time).
    - **Story Editor and Notebook** show a Conflict dialog: who/when, the other version's text and the user's text side by side (read-only), and three actions: **Overwrite with mine** (re-sends the user's save with `If-Match` set to `current_version`, or `*` when that is `null`; after a `*` save the base follows the version it wrote), **Keep theirs** (discards the user's text and reloads the editor from `current`; the user's text is copied to the clipboard first and the dialog says so), **Copy my text** (copies, keeps the dialog open). Auto-save stops while the dialog is open. Closing the dialog keeps the user's text in the editor, still unsaved, with auto-save paused until the next explicit save (which conflicts again if nothing changed). Unsaved title, date and place edits are never replaced by a refetch.
    - **Short-lived editors**: the dialog or form stays open with the user's input (the event editor resets its form only when opened, never because the cached person was refetched), and a toast says "<name>: <who> changed it <when>. Your change was not saved." with an **Overwrite** action (re-sends the same change with `If-Match: current_version`, or `*` when that is `null`). Child and sibling flows instead re-run against the freshly fetched person; spouse flows (two writes) ask the user to try again. Saving again from the form recomputes the change from the refreshed data.
    - **Discarding** a story edit session reverts with `If-Match`; on 409 it does not revert (that would overwrite the other person's change), says so, and shows the other person's version (`current`), not the snapshot. If the revert fails otherwise, a toast says so and the editor stays open with what the server still has; if nothing was saved since editing started, there is nothing to revert and the edits are simply dropped (a save that got no answer counts as saved, since it may have arrived). Discarding stops photo uploads first, since the revert would wait for them. One that had already reached the server makes the revert conflict; when `current` differs from the copy this session last loaded or saved in nothing the editor writes (only photos), the revert, like any save of the editor, is sent again with its version. The same goes for a `current` that is what an earlier save of this session sent: that save arrived and only its answer was lost, so it is not someone else's change. After an Overwrite that failed, the story is still the other person's, so Discard does not revert it, also when a photo was added or removed since. The revert puts the date back as it was written, also one the app can't read. An emptied date or place is sent as `null`, which removes it; `PUT /api/stories/:id` keeps fields that are left out. A copy fetched while editing that differs in only that way becomes the base version, but not what Discard goes back to. A story deleted elsewhere (`404`) has nothing to revert either: a toast says so and the page is left.

---

## **6. User Experience (UI) Specification**

### **6.1 Architecture & Tooling**

- **Location**: `client/` directory within the monorepo. Separate Vite config, built independently. Production build output served by Fastify via `@fastify/static`.
- **Framework**: Vite + React 19 + TypeScript.
- **Routing**: TanStack Router (file-based routes).
- **Data Fetching**: TanStack Query — **all** API calls go through Query hooks with optimistic update wrappers from day one. Mutations use `onMutate` → optimistic cache update, `onError` → rollback, `onSettled` → invalidate.
- **UI State**: Zustand for UI-local state (sidebar collapsed, active panel, modal visibility, active tab). Keeps component tree clean; avoids prop-drilling and excessive Context providers.
- **Component Library**: shadcn/ui (Radix primitives + Tailwind CSS). Provides accessible, unstyled-by-default components with full style control. Import components as needed — no monolithic bundle.
- **CSS**: Tailwind CSS v4 with Dark Mode palette (Slate/Zinc/Neutral base). Custom design tokens for spacing, color, and typography via `tailwind.config.ts`.
- **Typography**: `Inter` (UI chrome), `Fira Code` (data fields, IDs, dates), `Merriweather` (story narrative content). Served by the app itself: variable WOFF2 files from the `@fontsource-variable/*` packages (SIL OFL 1.1), imported in `client/src/index.css` and bundled by Vite into `/static/`. Their families are named `Inter Variable`, `Fira Code Variable` and `Merriweather Variable`; anything that names a font uses those (canvas labels and Milkdown's theme included). They cover Inter 100–900 with italics and the optical size axis, Fira Code 300–700, and Merriweather 300–900 with italics; a browser fetches only the files (one per script and style) a page has text for. No part of the app is loaded from another host, so a page never waits for one (images that stories and notes link to by URL are their authors' choice).
- **Icons**: Lucide React (consistent, tree-shakeable icon set used by shadcn/ui).

### **6.2 Layout Strategy**

#### **6.2.1 Theme**

- **Dark and Light Mode**: Dark mode is the default (high contrast, Slate/Zinc/Neutral base palette). The **light/dark toggle** is in Settings → Appearance, in the Command Palette (**Switch Theme**, Section 6.4) and, on mobile, in the navigation drawer (Section 6.2.2); there is none in the TopBar. Both themes must be visually polished and consistent — not just a color inversion. Theme preference is persisted in `localStorage` (`theme`); an inline script in `client/index.html` applies it before React mounts. All color tokens are CSS custom properties (e.g., `--background`, `--foreground`, `--muted`, etc.): light values on `:root`, dark values on the `.dark` class of `<html>`. Switching themes requires only toggling that class.
- **Design Language**: Clean, professional, data-dense. Think VS Code meets Grafana — no decoration for its own sake, no heritage textures. Every pixel serves information.

#### **6.2.2 App Shell**

The shell is the same on every page: a left navigation, a top bar, and the page below it. How the navigation shows depends on the width (breakpoints below). `tests/e2e/responsive.test.ts` checks every page at each width, and `tests/e2e/touch-targets.test.ts` the size of every control on a touch screen.

```
Desktop (≥1280)                          Tablet (768–1279)          Mobile (<768)
┌────────────┬─────────────────────────┐ ┌───┬──────────────────┐   ┌──────────────────────┐
│ ◆ Graph    │ Title  [toolbar…] [+ New]│ │ ◆ │ Title [tool…][+] │   │ ☰ ← Title    [+] ⋯ 🔍│
│ ◆ Map      ├─────────────────────────┤ │ ◆ ├──────────────────┤   ├──────────────────────┤
│ ◆ People   │                         │ │ ◆ │                  │   │ [search……………………]    │
│ ◆ Stories  │      [Page content]     │ │ ◆ │  [Page content]  │   │ (chip)(chip)(chip)→  │
│ ◆ Assets   │                         │ │ ◆ │                  │   ├──────────────────────┤
│            │                         │ │   │                  │   │    [Page content]    │
│ 🔍 Search  │                         │ │ 🔍│                  │   │                      │
│ ⚙ Settings │                         │ │ ⚙ │                  │   │                      │
│ ● 162 ppl  │                         │ │ ● │                  │   │                      │
└────────────┴─────────────────────────┘ └───┴──────────────────┘   └──────────────────────┘
 labelled rail (collapsible)              icon rail + tooltips        ☰ opens the nav drawer
```

- **Breakpoints** (one set for the whole client, exposed by a `useBreakpoint()` hook (`client/src/shared/lib/breakpoint.ts`, which reads the same media queries as Tailwind v4's `md` and `xl`, `48rem` and `80rem`, so the two agree at any default font size) and Tailwind's `md`/`xl`; no other viewport widths are used, so no `sm:`, `lg:` or `2xl:` variants and no breakpoints in script (`window.innerWidth` comparisons); the widths below are at the default 16 px font size):
  - **mobile** `<768px` (below `md`)
  - **tablet** `768–1279px` (`md` up to `xl`)
  - **desktop** `≥1280px` (`xl` and up)
  - Rules about the space a component has (not the device) are **container rules** and are named as such, e.g. the charts' compact mode (Section 6.7). They are never written as viewport breakpoints.
- **App frame**:
  - The root fills the dynamic viewport (`h-dvh`, not `100vh`, so the bottom isn't hidden under mobile browser toolbars) and pads for the safe areas (`env(safe-area-inset-*)`). `client/index.html`'s viewport meta includes `viewport-fit=cover`, without which the insets are 0.
  - **No sideways overflow anywhere.** Nothing on a page may be wider than the viewport, and nothing may scroll sideways except containers meant to (below). Page-level wrappers that hide overflow (the root, `main`, `PageShell`, chart canvases) use `overflow: clip`, not `overflow: hidden`: a hidden box is still a scroll container, so focusing an off-screen control scrolls it and leaves the page stuck sideways, while a clip box cannot be scrolled. Clip only where both axes clip (`overflow-x: clip` with `overflow-y: auto` computes to hidden/auto, which can be scrolled again).
  - Every container meant to scroll sideways (the mobile toolbar's chip row, tab lists, the story filmstrip) is marked `data-scroll-x`, and keeps the scroll inside itself.
- **Navigation**: items **Graph** (`/`), **Map**, **People**, **Stories**, **Assets**, then at the bottom **Search** (opens the Command Palette, Section 6.4), **Settings** (hidden from guests), **Sign in** (guests) or **Sign out** (signed-in users), and the status indicator. Import is not a nav item: it lives in Settings → Data (`/import` redirects there).
  - **Desktop**: a rail with icons **and labels**, collapsible to icons only by a toggle at its foot ("Collapse navigation" / "Expand navigation", with `aria-expanded`); the collapsed state is kept in `uiStore` (`navCollapsed`, persisted to `localStorage` as `nav-collapsed-v1`).
  - **Tablet** (and the collapsed desktop rail): icon-only rail, 64 px wide, each item with a tooltip (on hover and on focus). On a low touch screen (a phone turned sideways, up to 500 px high) its items are closer together and **Sign out** is left out (it is in Settings → Account), so that all five pages show; where even that doesn't fit, the pages scroll, with the open page's item in view.
  - **Mobile**: no rail. A **menu button** (hamburger, accessible name "Open navigation") at the left of the top bar opens a left **Sheet drawer** (a dialog named "Navigation") over the page with a backdrop: icon + label rows for the same items, then the theme as a **Dark mode** switch and the status indicator. The drawer closes on navigation, `Escape`, the backdrop or its close button, and returns focus to the menu button; its **Search** closes it and then opens the palette. Widening the window past `md` closes it.
  - Every nav item has an accessible name equal to its label (`aria-label` on icon-only forms), so screen readers and `getByRole('link', { name })` find it.
  - **Settings entry** additionally shows an amber dot badge while the repository is dirty or has pending writes (`dirty || hasPending` from `GET /api/system/git-status`), and, once the repository has a commit, the current Git branch (muted monospace, max 16 chars): in its tooltip on the icon rail, as muted text next to the label where labels show. See Section 6.12.
  - **Sign out** shows the username next to its label where labels show, and in its tooltip on the icon rail.
  - **System status indicator** at the foot of the navigation (`role="status"`): a `StatusDot` for `hydrationState` from `GET /api/system/status`, polled every second while loading and every 30 s once ready (green "Ready"; amber "Connecting…" or "Loading"; red "Offline" when the status can't be fetched), with the people count once ready ("162 people", "1 person"; `totalPeople` from `GET /api/stats`, which leaves out what a guest may not see, so not the status's `nodeCount`, which counts stories too; refreshed after every write, like the git status). On the icon rail it shows the dot only, with the state and count in its tooltip, its accessible name and its screen-reader-only text ("Ready, 162 people"; a live region announces its text, not its name).
- **Top Bar** (one row, `min-h-14`, grows rather than overflows):
  - Mobile menu button (mobile only), the app logo (from `md` up), then the optional **back link** and the page **title** (from `PageShell`, below). The title is the page's only `h1` (truncated when long, its full text in a tooltip); pages render no second `h1` under it (a story's own title in the reader is an `h2`). Before a lazily loaded page has mounted its `PageShell`, the top bar shows a title from the route.
  - The page's **toolbar** (≥`md` only; on mobile it is a row of its own, below), **primary action** and **secondary actions**.
  - A **search button** (magnifying glass, accessible name "Search") at **every width**, at the right end, which opens the Command Palette. On desktop it shows the hotkey hint (`⌘K` on Apple platforms, `Ctrl K` elsewhere).
  - No breadcrumb trail (removed; pages with a parent use the back link) and no user avatar: sign-in and sign-out are in the navigation and in Settings (Section 6.8.2).
- **Page anatomy**: every route renders through `PageShell` (`client/src/shared/components/layout/PageShell.tsx`), including its loading and not-found states, the 404 page and the guest's "Sign in to see settings". `PageShell` owns the top-bar content: it renders into a slot of the top bar that only it and `TopBar` may use (`TopBarSlot.tsx`; the client's ESLint config forbids importing it anywhere else), so no page portals into the top bar on its own:

  ```
  PageShell
    title             → top bar title (the page's h1)
    back?             → back link before the title, on pages with a parent (Story, Person): an arrow and the
                        name of the page it leads to ("← Graph"), the arrow only on mobile; accessible name
                        "Back to Graph". See Back link
    primaryAction?    → one button, always visible (New Person, New Story, Upload, Save, Edit Story, Add Event);
                        icon-only with an accessible name on mobile
    secondaryActions? → e.g. Delete / Discard next to Save (ghost buttons before the primary action from md up);
                        on mobile, and on tablets for a page with more than fit (Person), in a "⋯" menu (a button named "More actions" opening a menu of menuitems)
    search?           → the page's search field
    toolbar?          → filters, sorts, mode switches, summaries ("12 stories")
    maxWidth?         → 'reading' (720 px) | 'content' (1400 px) | 'full' (the default); see Content width
  ```

  - **Back link**: leads to **the page the user came from, as they left it** (the graph's mode, position and zoom; the map's scope, years, camera and open event; the filters, sort and page of People, Stories and Assets, whose lists start at the top, on the last page when there are fewer pages by then; what was searched for), one step at a time: Graph → person → relative → "Back to" the person → "Back to Graph". It goes back in the tab's history rather than opening the page anew, so it and the browser's back button do the same. Skipped are other states of the same page (a story being edited) and the form of a new story. Only when there is no earlier page of the app (a link from elsewhere, a new tab) does it lead to the parent: People or Stories. What it is called comes from the earlier page's title (`client/src/shared/lib/navTrail.ts`, kept in `sessionStorage` so that it survives a reload, cleared on sign-out). The lists' state is kept in memory (`keptState.ts`), so a reload starts them afresh.

  Actions are data (`PageAction`: label, icon, `onClick`, optional `disabled` and `destructive`), not markup, so `PageShell` can render each as a button or a menu item. A menu item's action runs once the "⋯" menu has closed, so a dialog it opens returns focus to the "More actions" button.

  - **≥`md`**: the search field and the toolbar render inline in the top bar between the title and the actions, and **wrap** onto more rows when they don't fit (`flex-wrap`; the bar grows via `min-h-14`). The title is truncated further before any control covers another.
  - **<`md`**: the toolbar renders as a **second row below the top bar**: the search field full width (on the Graph and Map the person pickers, whose lists the chip row would clip), then a horizontally scrollable **chip row** (`data-scroll-x`) holding the `toolbar` (filters, sorts, mode switches). Rarely used controls go into the "⋯" menu. The primary action stays in the top bar, unless the page's own section puts it in a footer that stays visible (the story editor's Save, Section 6.9.3).
  - **Content width**: the page body is centred at its `maxWidth` on wide screens, its side padding included (on People the padding is outside it). The scrollbar stays at the window's edge: a page with a scroller of its own (People, Stories) sets `ownScroller` and puts its content in a `PageColumn`, which has the page's width.

    | `maxWidth` | Pages |
    |---|---|
    | `reading` (720 px) | Stories, the story reader and editor, Search, Settings |
    | `content` (1400 px) | People |
    | `full` | Graph, Map, Person (three columns), Assets (as many columns as fit, up to 6, Section 6.10) |
- **Touch rules** (any width). What a device's pointer can do and how precise it is are separate things: a touchscreen laptop has a mouse too, and a tablet can have one. Visibility follows the first two rules, sizes the third:
  - **No control appears only on hover** where the screen can be touched (`(hover: none)` or `(any-pointer: coarse)`, so also on a touchscreen laptop): what a mouse reveals by hovering is always visible there. Where there is only a mouse, it shows on hover and on keyboard focus. A pencil or chevron that says "you can edit this" shows only to those who can. The story editor's handles beside a line, around a table and under a photo (its height) are for a mouse; on touch screens typing `/` opens the same menu as a line's "+". (`reveal-on-hover`, and the `touch:` and `mouse:` variants, in `client/src/index.css`.)
  - **Photo and story cards** (the asset gallery, a person's Media tab, the story filmstrip, the Stories list) have their actions on the photo or in the corner for a mouse. Where the screen can be touched, a tap on the card opens it, and its other actions are in one **"⋯" menu** below the photo or beside the title, never on the photo. A card without other actions (viewers, guests) has no menu. A tap outside an open "⋯" menu only closes it.
  - Tap targets are at least **44 × 44 px** where the main pointer is coarse (`pointer: coarse`); denser sizes are for fine pointers only. A base rule in `client/src/index.css` gives every button, tab, option, menu item, link and field that size, so a new control has it too. Switches, radio buttons, checkboxes and the slider's thumbs keep their size and have a larger area around them that takes the tap (or a label that does). Exempt: links and @mentions inside running text, people and expand chevrons drawn in the charts (which can be zoomed), events on the map (likewise), the map library's attribution, and the splitters between columns (the column headings' buttons do the same).
  - **Hover cards** (`PersonChip`, @mentions, the force graph) are for a mouse (whichever pointer is the device's main one) and, on chips, for keyboard focus. Touch skips them: one tap on a chip or a mention opens the person, one tap on a person in a chart opens the preview.
  - Why a button can't be used yet is not only in a tooltip: the map's scope buttons say it when pressed without a focal person. A date that can't be read, of an event (its start or end), a marriage added in Manage Relationships, a photo or files being uploaded, says so under its field (`SmartDateInput`'s `problem`), and pressing Save (or Upload) goes to that field. A date the event already has that can't be read (an import's "BET 1900 AND 1905") doesn't stop other changes to the event, and is kept with its `sort_date`.
  - Every text input, textarea, select and editable field is at least **16 px** on mobile, so iOS does not zoom on focus: the base `Input`'s and `CommandInput`'s `text-base md:text-sm`, and any smaller size only from `md` up (`md:text-xs`, never a bare `text-sm` or `text-xs`). The Milkdown editor's text and its link and caption fields follow the same rule.
  - Dialogs become **bottom sheets** below `md`, the full width of the screen (`max-h-dvh`), with their actions in a footer that stays visible. See **Dialogs** below.
- **Dialogs** (the shared `DialogContent` and `AlertDialogContent`):
  - Three parts, the same elements at every width, so resizing the window or turning the phone keeps typed text and the scroll position: a header (title, description), a body (`DialogBody`), the only part that scrolls, and a footer (`DialogFooter`), always in view. The footer's buttons are a row that wraps.
  - **Below `md`**: forms, pickers and editors are **full-height** sheets. A **short confirmation** (`size="fit"`, and every `AlertDialog`: delete, discard, remove, restore, rebuild, import) is a sheet at the bottom of the screen only as tall as its text, so the page it asks about stays in view behind it. Sheets pad for the safe areas.
  - **From `md` up**: centered, never taller than 90% of the space there is. A phone turned sideways is in this range, so the body still scrolls and the footer still shows on a screen 390 px high.
  - **On-screen keyboard**: browsers lay it over the page without changing the viewport units, so its height is measured (`useKeyboardInset`, from `visualViewport`) and kept in the CSS variable `--keyboard-inset`; dialogs, the asset lightbox, the palette and the story editor's footer stay above it. Pinch zoom does not count as a keyboard. The field or line being typed in is scrolled back into view when the keyboard opens.
  - A list that drops down from a field (people, places, event types) scrolls the body to show it, and Escape closes the list before the dialog. When the width changes while a dialog is open, focus returns to the button its action has moved to (top bar, "⋯" menu or footer).
  - Long unbroken words (a snapshot's or a file's name) wrap inside the dialog.
- **Focus after a dialog** (any width): closing a dialog returns focus to what had it when the dialog opened (the shared `DialogContent` and `AlertDialogContent` do this, since most dialogs open without a Radix `Trigger`), so a dialog that a Command Palette command opens returns it to what opened the palette. If the dialog navigated, focus is left to the new page. A confirmation that leaves the page only after a request (the story's Delete and Discard, which can close before the page changes) says so with its own `onCloseAutoFocus`, so focus is left alone there too.
- **Editing on phones**: adding and editing events, people (names, relationships, private flag) and stories has full parity on mobile. Bulk upload and GEDCOM import must work on mobile but may stay desktop-first in layout.
- **Toasts** appear top-centre on mobile (clear of bottom-docked bars such as the map time slider), bottom-right from `md` up, offset by the safe areas.

#### **6.2.3 Route Structure**

| Route | Page | Description |
|:------|:-----|:------------|
| `/` | Graph (Dashboard) | Visualization modes (Force Graph / Fan Chart / Pedigree), Section 6.7 |
| `/people` | People Browse | Searchable/filterable list of all people |
| `/people/:id` | Person Detail | "Holy Grail" layout: 3 columns on desktop, 2 and a drawer on tablet, tabs on mobile (see 6.5.1) |
| `/stories` | Stories Feed | Blog-feed view of all stories |
| `/stories/:id` | Story Reader/Editor | Full-page reader with filmstrip; split-pane editor |
| `/map` | Map View | Interactive world map of geocoded event locations |
| `/assets` | Asset Gallery | Universal grid of all media; orphan detection |
| `/import` | GEDCOM Import | Redirects to Settings → Data (`/settings#data`), where the upload form and hydration progress are |
| `/settings` | Settings | System status, auth config, cache management, Git status |
| `/search?q=` | Search Results | Full-page search results (linked from CmdK "View all") |

### **6.3 Component System**

#### **6.3.1 Base Components (shadcn/ui)**

Import and customize these shadcn/ui primitives:

- `Button`, `Input`, `Label`, `Textarea` — form controls
- `Dialog`, `Sheet` — modals and slide-over panels
- `DropdownMenu`, `ContextMenu` — action menus
- `Command` (cmdk) — Command Palette foundation
- `Tabs` — panel switchers (Context Panel, Settings page)
- `Badge` — relationship type indicators, tags
- `Tooltip`, `HoverCard` — info on hover / person preview
- `Separator`, `ScrollArea` — layout utilities
- `Skeleton` — loading states
- `Sonner` (toast) — optimistic update confirmations and error notifications
- `Resizable` — panel resizing (Holy Grail columns)

#### **6.3.2 Custom Components**

| Component | Description |
|:----------|:------------|
| `Avatar` | Person photo (from first `assets` entry via `/assets/`) or generated initials. Circular, multiple sizes (sm/md/lg). Uses `object-cover` to fill the circle, cropping non-square images proportionally — never stretching or distorting. |
| `PersonChip` | Compact inline reference to a person: Avatar + Name + relationship type badge. Click or tap → navigate to `/people/:id`. Mouse hover or keyboard focus → `HoverCard` with mini bio preview (name, dates, photo); a tap never opens it (Section 6.2.2). |
| `EventCard` | Timeline item for a life event. Shows event type icon, date, location, description. Expand for details. Click to edit (inline or modal). |
| `StoryCard` | Timeline item for a story mention. Shows title, excerpt, mentioned persons. Click → expand/navigate. |
| `GapIndicator` | Visual break in timeline showing the year gap (e.g., "—— 15 years ——"). |
| `StatusDot` | Colored indicator: green (ready), amber (loading), red (error), with an accessible name stating the state (decorative where text beside it already says the state). Used in the navigation's system status indicator (Section 6.2.2). |
| `HydrationProgress` | Full-screen overlay on boot. Connects to SSE stream, shows progress bar with phase/percent/node count. Fades out when `hydrationState === "ready"`. |

#### **6.3.3 Entry Fields (dates, places, people)**

The same components wherever a date, a place or a person is entered (stories, events, relationships, a photo's details, uploads, geocoding), at every width. The rule behind them: **what is typed, offered and picked can be read in full**.

- **Width**: a field is as wide as what it is in, never a fixed width. Fields sit side by side only where each has room.
- **Nothing is drawn over a field.** What the app makes of the text is on a line below it: "Sorted as 1926-09-27" under a date (`SmartDateInput`) when that isn't what was typed, or why the date can't be read; the coordinates under a picked place.
- **Long text wraps**: a place and a story's title (`WrappingInput`) grow by a line when they don't fit. They stay one line of text: Enter and pasted line breaks add none, and Enter ("Done") puts a phone's keyboard away.
- **Suggestions** (`SuggestionList`; places in `PlaceSearchCombobox`, people in `PersonSearchCombobox` and the asset search): rows wrap and are never cut off. A place has its name on one line and its county, state and country below, less what the name itself says ("Singapore"); a person has picture, name and birth year. The arrow keys choose (from the last to the first and back), and so does moving the mouse, but not a list that opens or scrolls under a mouse at rest; Enter picks, Escape closes the list. Typing on un-chooses, also when what was typed is deleted again, so Enter keeps what was typed. The dialog or page scrolls to show the list with its field, and the list is no taller than the space there, above the keyboard and the footer.
- A field for one person (`PersonSearchCombobox` with `onClear`: a parent, a spouse, an event's partner) keeps the name picked; once other text is typed, nobody is picked, also for an event being edited: saving asks for a partner.

### **6.4 Command Palette (`/`, Cmd+K)**

The primary navigation and search tool. Built early — it drives all navigation and forces real search latency testing against the paginated `/api/search` endpoint.

- **Trigger**: Global hotkeys `/` (ignored while typing in a text field or editor, and with Cmd, or Ctrl without Alt, held; typed with Option or AltGr, as some keyboard layouts do, it opens the palette) and `Cmd+K` / `Ctrl+K` (works everywhere, including text fields; not with Shift or Alt held) (`isPaletteHotkey`, `client/src/features/search/paletteHotkey.ts`), or the **search button in the Top Bar**, present at every width (Section 6.2.2), and the **Search** item in the navigation. On mobile the palette opens anchored to the top of the screen, the full width, so the on-screen keyboard doesn't cover it; its list ends above the keyboard, and its input is at least 16 px.
- **Foundation**: shadcn/ui `Command` component (wraps `cmdk` library).
- **Behavior**:
  1. On open: Focus input, show recent/suggested items and static Commands list.
  2. On keystroke: Debounced input (300ms) queries `GET /api/search?q=...&limit=20`.
  3. Results rendered in four categorized sections:
     - **People** (with Avatar thumbnail)
     - **Stories** (with title + excerpt)
     - **Places** (with location name)
     - **Commands** (the static list below, shown as **Actions**; always available, filtered by the query string and by role)
  4. Keyboard navigation: `↑`/`↓` arrows, `Enter` to select, `Escape` to close.
  5. On select: Navigate to `/people/:id` (person), `/stories/:id` (story), `/map?place=` (place), or execute command action.
  6. Footer action: "View all results →" links to `/search?q=...` full-page results.

**Commands List** (static; the palette's **Actions** group):

Commands are listed in this order, in one **Actions** group. Each is hidden from roles that may not use it (`usePermissions()`, `client/src/shared/api/auth.ts`; the server enforces roles regardless, §7.3). A guest (§6.14) sees no command that writes or exports. When the session is unknown (the check failed) or auth is off, everything is shown, as elsewhere. While the query is empty the group comes first and shows at once. Once the user types, it comes after People, Stories and Places and holds only the commands matching the query: case-insensitively, every whitespace-separated word of the query appears in the command's label or one of its keywords. For a typed query the group appears only once the search has caught up with it (the 300 ms debounce has passed and `/api/search` has answered), together with the results, so an Enter typed before then runs nothing (`actionsReady`). The group is left out when nothing matches. The list, its role gates, its matching and `actionsReady` live in `client/src/features/search/paletteCommands.ts`. The palette does no matching of its own: `cmdk`'s `shouldFilter` is off, so People, Stories and Places are shown as `/api/search` returns them, in its order, with no client-side fuzzy re-filtering. "No results found" shows only when nothing is listed, neither results nor actions; with an empty query the actions are always listed (every role has some), so there is no empty-query placeholder.

| Command | Shown to | Keywords | Action |
|:--------|:---------|:---------|:-------|
| Create Person | editors, admins | new, add, people | Opens the new-person dialog (the one on `/people`) over the current page; on create, goes to `/people/:id` |
| Import GEDCOM | editors, admins | upload, ged, data, settings | Goes to Settings → Data (`/settings#data`), where the import is, scrolled to Data; run again while already there, it scrolls back to Data. (`/import` redirects to `/settings#data`.) |
| Export GEDCOM | every signed-in role, not guests | download, ged, data | Triggers the `GET /api/export/gedcom` download (§5.3), with a toast on success or failure, as Settings → Data does (`useGedcomExport`) |
| Switch Theme | everyone | dark, light, mode, appearance | Toggles light/dark mode (`uiStore.toggleTheme`, as Settings → Appearance) |
| Create Snapshot | editors, admins | new, tag, git, history | Opens the New Snapshot dialog of Settings → Snapshots (§6.12) over the current page |
| Force Rebuild | admins | cache, hydrate, reindex, system | Asks first, with the same confirmation dialog as Settings → Cache Management (§6.12), opened once the palette has closed; then `POST /api/system/rebuild`. Ignored while a rebuild is running |
| View Map | everyone | places, geography | Goes to `/map` |
| Show focal lineage on Map | everyone, only while a focal person is set | lineage, ancestors, focal | Goes to `/map?scope=lineage&person=<focal id>` |
| View Assets | everyone | photos, media, files, documents | Goes to `/assets` |

Selecting a command closes the palette and clears the query first. A dialog a command opens (Create Person, Create Snapshot, the Force Rebuild confirmation) waits until the palette has finished closing; reopening the palette drops a dialog still waiting.

### **6.5 The "Holy Grail" Person Detail Page**

A dense layout: three columns on desktop, fewer on narrower screens (Section 6.5.1). The most critical view in the application. The top bar (Section 6.2.2) has the back link `← People`, the person's primary name as the title, and the actions (Section 6.5.3); the Identity Panel's click-to-edit name is not a heading.

```
┌──────────────┬──────────────────────┬──────────────┐
│   Identity   │      Timeline        │   Context    │
│   (Left)     │      (Center)        │   (Right)    │
│              │                      │              │
│  [Avatar]    │  ┌────────────────┐  │ [Tabs]       │
│  Name ✏️     │  │ Birth 1842     │  │ Assets|Notes │
│  Birth-Death │  │ Marriage 1867  │  │              │
│  ──────────  │  │ ── 12 years── │  │ [Asset Grid] │
│  Parents     │  │ Census 1880   │  │              │
│    [Chip]    │  │ Story: "The.."│  │ [Scrapbook]  │
│  Spouses     │  │ Death 1910    │  │              │
│    [Chip]    │  └────────────────┘  │ [GEDCOM]     │
│  Children    │                      │              │
│    [Chip]    │  [+ Add Event]       │              │
│  Siblings    │                      │              │
│    [Chip]    │                      │              │
│  ──────────  │                      │              │
│  Tags        │                      │              │
└──────────────┴──────────────────────┴──────────────┘
```

#### **6.5.1 Panel Behavior**

The layout depends on the width (breakpoints in Section 6.2.2). The same panels show at every width (`features/people/components/PersonPanels.tsx`):

- **Desktop (`≥1280px`)**: the three columns above, headed **Profile**, **Timeline** and the Context Panel's tabs, **resizable** via drag handles (shadcn/ui `Resizable` / `react-resizable-panels`) and each **collapsible**.
  - Default proportions 22% / 50% / 28%; minimums 15% / 30% / 15%.
  - A button in each column's header ("Collapse Profile" / "Collapse Timeline" / "Collapse Context") collapses it to a 40 px strip, which is itself the button that expands it again ("Expand …") to the size it had. Focus moves from the one button to the other. Dragging a handle well past a column's minimum collapses it too, and dragging a strip outwards expands it. The other columns share a collapsed column's room in proportion.
  - One column is always open: the last open one's collapse button is disabled.
  - A collapsed column stays mounted, and keeps its contents at the width they had, so its scroll position and an open notebook editor are kept. Expanding a column never squeezes another below its minimum width.
  - Sizes and collapsed state are kept in `uiStore` (`personPanels`), so they persist while moving between people and pages. They are for the session only: a reload starts from the defaults.
- **Tablet (`768–1279px`)**: two fixed columns, Profile (the Identity Panel) and Timeline. The Context Panel (Section 6.5.4) opens in a drawer from the right (a `Sheet`, a dialog named "Context") from the **Context** button in the page toolbar. It closes with `Escape`, the backdrop or its close button, and returns focus to the Context button. Toasts can be used while the drawer (or any dialog) is open, without closing it. The asset lightbox opened from the drawer shows over the whole page, and `Escape` closes the lightbox first. Turning the device keeps an open lightbox, with anything being typed in it; a dialog open at that moment stays on top, and the drawer opens once it closes.
- **Mobile (`<768px`)**: one column with tabs: **Profile** (the Identity Panel), **Timeline**, **Media** (the Context Panel's Assets), **Notebook**, and **More** (tabs GEDCOM and History; absent for guests, who get neither).
- **Moving between people** opens a person on their Profile, scrolled to the top, with the drawer closed. The Context Panel keeps its tab.
- **Crossing a breakpoint** (turning a phone, whose long side can count as a tablet) keeps what was open: a phone's Media, Notebook or More tab becomes the open drawer on the same tab, and back. On desktop the drawer's state is dropped, since the Context Panel always shows.
- Notebook text being edited is never lost to a tab switch, a closed drawer, a collapsed column or a breakpoint: it is still there, unsaved, when the notebook shows again.
- Tab lists that can be wider than their panel (the Context Panel's, the mobile tabs) scroll sideways inside their own row (`data-scroll-x`), never the page.

#### **6.5.2 Identity Panel (Left)**

- **Avatar**: Large circular photo (first `assets` entry) or generated initials.
- **Name**: Primary name displayed prominently. **Click-to-edit** — inline text field, saves via `PUT /people/:id` with optimistic update. Other names shown below in muted text.
- **Vital Dates**: Birth–Death date range. Click-to-edit.
- **Sex**: Badge indicator (M/F/I/U).
- **Private Toggle**: Small lock icon button (editors; read-only badge for viewers when set). Saves `PUT /people/:id { private }`; when enabled the person is hidden from guests (see Section 6.14).
- **Relationship Sections** (from `_computed`): Collapsible groups for **Parents**, **Spouses**, **Children**, **Siblings**. Each person rendered as a `PersonChip`:
  - **Hover**: `HoverCard` shows mini bio preview — avatar, name, birth–death dates, relationship type.
  - **Click**: Navigate to `/people/:id` for that person.
  - Each group has **quick-action buttons**:
    - Parents: "Add Father" / "Add Mother" (separate buttons, sets relationship type hint)
    - Spouses: "Add Spouse/Partner" (opens Event Editor pre-set to `marriage` type)
  - Under each spouse is how the marriage stands, in words and with an icon (a broken heart for a divorce): "Married 1900", "Divorced · married 1900", "Widowed"; the year only when known. In the order of `allSpouses`.
    - Children: "Add Child" (creates new Person with current as parent)
    - Siblings: "Add Sibling" (creates new Person inheriting current person's parent IDs)
- **Tags**: Inline editable tag list with add/remove.
- **Stats Bar** (bottom of panel): Compact summary row — e.g., `Lived 42 years · 3 Children · 14 Stories`. Derived from `_computed` and story mention count. Clicking "14 Stories" scrolls Timeline Feed to StoryCards.

#### **6.5.3 Timeline Feed (Center)**

The integrated feed of life events, stories, and gaps. **Virtualized** — only visible items rendered via `@tanstack/react-virtual`.

- **Data Source**: `GET /people/:id?timeline_limit=50&timeline_offset=0`. Uses TanStack Query `useInfiniteQuery` for infinite-scroll pagination.
- **Virtualization reliability**: The virtualizer scroll container must have a deterministic, non-zero height on first render. The container must use explicit height (`h-full` on a flex-stretched panel, with the panel group having `h-full` from the route root) rather than relying on post-paint layout resolution. The virtualizer must observe the container for resize events so that if the initial height is 0, it recalculates automatically when the container reaches its final height. Timeline data must render correctly on both fresh in-app navigation and hard browser reloads.
- **Item Types**:
  - `UnknownDateHeader`: Section divider rendered at the very top of the feed when any undated items exist. Styled as "Undated Events" label. Only rendered once.
  - `EventCard`: Displays event type icon, date (fuzzy `date` + sort-date), location, description excerpt. Expandable for full detail. **If the event has a geocoded `location` (lat/lng populated)**, renders a small static **map snippet** below the location text — a thumbnail tile showing the pinned location. Clicking the map snippet opens the `/map` view filtered to that place.
    Marriage, divorce and engagement cards name the partner (as text: the whole card is a button), and divorce has its own icon, a broken heart.
  - `StoryCard`: Title, excerpt, mentioned persons as `PersonChip` links. **If the story has attached assets**, shows a **thumbnail of the first asset** as a leading image (aspect-ratio 16/9, `object-cover`). Clicking the card navigates to `/stories/:id`.
  - `GapIndicator`: Visual break showing year gap.
- **Add Event**: the page's primary action (Section 6.2.2), editors only. Opens the Event Editor modal. **Write a story** (a new story mentioning this person, `/stories/new?person=<id>`) is a secondary action.
- **View on graph** and **View on map**: secondary actions, for everyone. Opening a person's page never changes the focal person; these two do, because the charts and the map's scopes are drawn around that person. A toast says so and offers **Undo** when somebody else was the focal person before.
  - **View on graph** opens the Graph in the mode it was last in: the force graph with the person in the middle, the fan chart and pedigree from their start position. Also when they already were the focal person and the chart had been moved elsewhere. The map drawer's "Open on Graph" does the same.
  - **View on map** opens the Map with the scope `Focal person` and the years from their first to their last event on the map and every event type, all of it in view. Both also show what was just added or changed (saving a person makes the graph's and the map's data out of date). **Undo** also puts back the map's scope, years and event types. It shows only when the person has a dated event with a position.
- **Edit Event**: Click an `EventCard` to open the Event Editor modal pre-filled with that event's data.

#### **6.5.4 Context Panel (Right)**

Tabbed panel with four tabs, the fourth being **History** (Section 6.12). Guests see only Assets and Notebook (Section 6.14). A column on desktop, a drawer on tablets, and tabs of the page on mobile (Section 6.5.1).

1. **Assets**: Grid of thumbnails (from `/assets/` static delivery). Click to expand/lightbox. Drag-and-drop upload via `PUT /people/:id/media`. Each thumbnail uses `object-cover` within a square aspect-ratio container (crops to square). Lightbox/full-size view uses `object-contain` to show the full image without cropping. Each thumbnail has a **delete button (×)** — clicking opens a confirmation dialog ("Delete this file permanently? This cannot be undone."). On confirm, calls `DELETE /api/people/:id/media/:filename`; asset removed from YAML and binary deleted from disk. **Optimistic update**: on confirm, immediately remove the asset from the local React Query cache before the API response (reverts on error). If the deleted asset was the primary photo, the avatar in the Identity Panel must immediately fall back to generated initials — no page reload required.
2. **Notebook**: `scrapbook_md` (lazy-loaded per spec 2.3B) in a Milkdown Crepe editor (see 6.9.5), readonly until "Edit" is clicked; Save/Cancel while editing. Cancel discards the text and shows the saved notes again. The editor belongs to one person: moving to another discards an unsaved edit and starts a new editor with their notes. Save reads the editor's current Markdown (not the debounced `onChange` state) and sends it via `PUT /people/:id` with `If-Match` (the person's version when Edit was clicked), then refetches the person. The editor stays open until the save succeeds; a failed save keeps the text. Text typed after Save keeps it open too, with that text still to save. A save still running after moving to another person reports its result all the same (a toast), and until it lands that person's notebook shows the text being saved, and a new edit starts from that text and the version it was written from, so it still conflicts with someone else's change. The read-only view follows the saved text as it changes. The text of a failed save is kept in memory, and the next edit of that notebook starts from it, until a later save of the notebook succeeds, the user cancels an edit that holds it, or they sign out; it is kept per user (`shared/store/notebookSaves`). A `409` opens the Conflict dialog (Section 5.5). Not when `current` has the text an earlier failed save sent: that save arrived and only its answer was lost, so the save is sent again with the version of `current`. Content safety: see 7.3.
3. **GEDCOM**: Read-only JSON view of `_gedcom` (unmapped tags preserved from GEDCOM import). Shows "No GEDCOM data available" when absent.

#### **6.5.5 Event Editor**

Full modal-based event editor for creating and editing all 16 event types. This is the primary data entry surface.

- **Trigger**: "Add Event" button or clicking an existing event card.
- **Layout**: Modal (`Dialog`) with:
  - **Event Type Selector**: Dropdown with all 16 types. Selecting a type dynamically shows/hides type-specific fields (e.g., `partner_id` for marriage, `cause` for death, `institution`/`degree` for education, `branch`/`rank` for military_service).
  - **Common Fields**: `date` (free text, fuzzy — validated in real-time by the frontend `parseToISO()` function; parsed ISO preview shown below field; **Save disabled** if non-empty and unparseable; **strict token matching** — unrecognized word tokens cause validation failure even if a 4-digit year is present in the string, e.g., "15 Jeune 1776" must fail validation because "Jeune" is not a recognized month abbreviation and must not silently fall back to "1776-01-01"), `sort_date` (ISO `YYYY-MM-DD` — **Save disabled** if non-empty and invalid), `location` (type-ahead input querying `GET /api/places/search`, shows resolved coordinates when a candidate is selected), `description` (Markdown textarea), `assets` (file selector).
  - **Type-Specific Fields**: Rendered conditionally based on selected event type (see spec Section 3.2).
  - **Partner Selection** (marriage/divorce): Searchable person selector that queries the graph — type-ahead with `PersonChip` results. Editing an event shows its partner's name in the field; a new divorce starts with the current spouse. The person themself is not offered. Under the field, for a marriage or divorce: "Also saved on <name>'s page."
- **Validation**: Client-side Zod validation mirroring the backend `EventSchema`. Show field-level errors immediately.
- **Save**: `PUT /people/:id` with the updated events array. Optimistic update via TanStack Query mutation.

#### **6.5.6 Relationship Editor**

For editing parent relationships (the only stored relationships per spec Section 3.1).

- **Location**: Section within the Identity Panel, or accessible via "Edit Relationships" button.
- **Tabs**: Parents | Children | Spouses | **Siblings**.
- **Add Parent**: Searchable person selector (same component as partner selection). Changing the search text after picking someone drops the pick, on every tab, so Add never links a person the field doesn't name. Select relationship type (biological/adopted/step/foster).
- **Remove Parent**: Confirm dialog before removing.
- **Remove spouse**: removes every marriage and divorce between the two, from both (Section 5.5 Couple events).
- **Siblings tab**: Siblings are derived from shared parents (`_computed.siblings`) — they cannot be stored directly. The Siblings tab displays current siblings as read-only `PersonChip` links. To link a new sibling, the user picks a person via search, then selects **one or more** of the current person's parents to assign to that sibling (each shown as a `PersonChip` with a checkbox; all checked parents are added simultaneously). Calls `PUT /people/[siblingId]` once with the full updated parents array. If the current person has no parents, the tab shows a hint to add parents first before linking siblings. A tooltip explains that sibling removal is done by managing the shared parent relationship.
- **Save**: `PUT /people/:id` with updated `relationships.parents` array. Backend handles edge reconciliation and `_computed` invalidation.

### **6.6 People Browse Page**

Searchable, sortable table/list of all people in the graph. Entry point from the sidebar.

- **Data Source**: `GET /api/people` (Sections 5.1 and 6.17), 50 people a page, with Previous and Next below the list. Turning the page, sorting and searching start from the top of the list.
- **Layout**: Dense table with columns: Avatar, Name, Born, Died, Tags (the first three, then how many more; on one line), Assets (how many are linked to the person).
- **Sorting**: by any column (its heading), and by **Last edited**, the default (newest first). A sort that has no column heading at the current width is a chip in the page toolbar: Last edited on desktop; Last edited, Tags and Assets on tablet; all six on mobile. Choosing the current sort again reverses it; Last edited and Assets start descending, the others ascending. The order is kept when the width changes. Search results are ranked, so while searching there are no sort chips and the headings are plain text.
- **Avatar column**: Displays the person's primary photo (first `assets` entry, provided as `primaryAsset` in `SlimPersonSummary`) if available, otherwise generated initials. Requires `primaryAsset?: string` field added to `SlimPersonSummary` by the `GET /api/people` endpoint.
- **Search**: Server-side search using `GET /api/search?q=...` — not client-side filtering. The inline filter queries the full dataset, not just the current page. Typing resets pagination to offset 0. Its people come back as the same summaries as in `GET /api/people` (Section 6.17), so dates show as written in both.
- **Opening a person**: the name is a link to `/people/:id`, so the keyboard reaches every person (one stop each) and a modified click opens a tab; a click anywhere else in the row or card opens the person too. A focused name is never under the sticky headings, and keeps the focus when the layout changes. The person pickers and the @mention popup show the birth year only, so a long date never hides the name.
- **Bulk Actions** (Phase 5+): Multi-select for tagging, exporting.
- **Virtualization**: Table body uses `@tanstack/react-virtual` for large datasets.
- **Responsive**: the Name column never collapses (its track has a minimum width; the other tracks give way first), and the headings (which stay in view while the list scrolls), the loading rows and the rows share one grid. Tablet drops the Tags and Assets columns. Mobile shows one card row per person (avatar, name, birth–death, or "b." / "d." when only one date is known) instead of the table; the search field and the sort chips are in the toolbar row (Section 6.2.2). When the layout changes (a resized window, a turned phone), or its rows change height with the width, the rows are measured afresh and the person at the top stays there (`useVirtualRows`, `client/src/shared/lib/virtualRows.ts`, which the asset gallery shares).

### **6.7 Dashboard**

The landing page. Overview of the family graph.

The page's toolbar (Section 6.2.2) holds the mode switch, the focal person picker, the force graph's **Find person** field, the view buttons (reset view, fullscreen; reload graph in force mode) and a summary (`162 people · 302 connections`). From `md` up, the picker and Find person are toolbar items after the mode switch, not the page's search field (which comes first), so switching modes doesn't move the mode buttons. On phones the picker, and in force mode Find person beside it, are the full-width row above the chip row (whose sideways scrolling would clip their lists), and the chip row holds the mode icons, the view buttons and then the summary. The fullscreen button shows only where the browser can do it (not on iPhones). There is no stats panel; system status is in the navigation and in Settings.

- **Visualization Mode Toggle**: Three switchable views, toggled by a segmented control: icons + labels from `md` up, icon-only (each with an accessible name) in the mobile chip row:

  #### Mode 1: Force Graph
  - **Library**: `react-force-graph-2d`.
  - Nodes = people, edges = parent-child + spouse relationships.
  - **Interaction**: Click node → person preview (a popover at the node, or a bottom sheet in compact mode) with **Make focal person** and **View profile** (`PersonPreviewCard`). With a mouse, drag a person to rearrange (springs back on release); a finger or a pen on a person moves the graph like anywhere else, whichever pointer is the device's main one.
  - **Who is clicked or hovered** is found by distance (`nearestPerson`), not by `react-force-graph`'s own detection, which reads colours back from a hidden canvas (browsers that resist fingerprinting, such as Brave, alter those) and takes a finger that moves by a pixel for a drag. A finger or pen may land up to 22 px beside a person (the nearest one counts); a press that moves up to 8 px is still a click.
  - A focal person set elsewhere (the Map, a person's page) is brought to the middle on the next visit; otherwise the graph is as it was left, also when people have moved because the tree's years changed (they stand at their birth year, counted from the middle of those years). Once the user moves the graph the camera is theirs, also when a first layout settles after that; leaving before the camera got to the person makes the next visit bring them to the middle.
  - The canvas is exactly as large as its panel, also on a phone turned sideways.
  - Spouse bonds visually distinguished: **solid edge** (active marriage) vs **dashed edge** (divorced/widowed).
  
  #### Mode 2: Fan Chart
  - **Full 360° ancestor circle** centered in viewport, radiating from a selected root person.
  - Each generation occupies a ring; root person circle at the center of the viewport.
  - **Color-coded by lineage**: hue-interpolated paternal (blue 220°) → maternal (rose 340°) branches.
  - **Generation depth selector**: buttons to show 3–6 generations.
  - **Pan/zoom**: see **Moving and zooming** below. It starts, also with another focal person (wherever they were picked), and Reset view leaves it, scaled down to show the whole fan.
  - **Click arc → person preview**: clicking a filled ancestor arc opens the same preview as the force graph (popover, or bottom sheet in compact mode); its **Make focal person** re-roots the chart to that person (stays on the page), **View profile** goes to `/people/:id`.
  - Root person selector: shared focal picker in dashboard header.
  - Arc labels (names) shown when the arc's angular width is at least 0.15 rad on the inner curved-text rings (generations 1–3) or 0.05 rad on the outer radial rings; the years line is added from 0.22 rad; labels are truncated to fit.

  #### Mode 3: Pedigree Chart
  - **Bidirectional adaptive tree**: shows both ancestors (negative generations) and descendants (positive generations) from the focal person.
  - **Adaptive layout**: simplified Reingold-Tilford algorithm — spacing adapts to actual subtree sizes instead of fixed 2^n slots.
  - Users can toggle between **horizontal** (ancestors left, descendants right) and **vertical** (ancestors above, descendants below) layouts with `aria-pressed` toggle buttons.
  - **Progressive disclosure**: default 3 generations up + 3 down (2+2 in compact mode). Expand chevrons on boundary cards reveal additional ancestors, descendants, or siblings per-node. The buttons are drawn above all cards, so no card covers one: those for ancestors and descendants in the gap between generations, the one for siblings on the card's edge near its bottom right corner (right edge when vertical, bottom edge when horizontal), clear of the name and dates.
  - **Person preview**: click a card to show a popover, or a bottom sheet in compact mode, with name, birth year, sex badge, primary asset thumbnail, and action buttons.
  - **Re-root from tree**: "Make focal person" button in preview re-roots the entire tree to the clicked person.
  - **"View profile"** button navigates to `/people/:id`.
  - **Pan/zoom**: see **Moving and zooming** below.
  - **Responsive**: cards scale down in compact mode, which also uses the bottom sheet for the preview and the reduced default depth.

- **Compact mode** (all three charts) is a **container rule**, not a viewport breakpoint: a chart is compact when **its own panel** is narrower than **640 px** (measured on the chart's container, so side panels that narrow the canvas count too). Compact mode uses bottom sheets instead of popovers for person previews (all three charts), the 2+2 pedigree depth, smaller pedigree cards, and legends that start collapsed. (`COMPACT_WIDTH`, `client/src/features/dashboard/panZoom.ts`.)
- **Legends** (force graph: "Legend"; fan chart: "Lineage") are a button in the bottom right corner that shows and hides the entries (`aria-expanded`). They are open by default except in compact mode; once the user has chosen, the choice holds for both, at every width, and is remembered (`legendOpen` in `dashboard-state-v1`).
- **Moving and zooming** (all three charts): dragging with the mouse or one finger pans (after 5 px, so a click stays a click), two fingers **pinch** to zoom around the point between them and move with it, and the scroll wheel zooms around the pointer, wherever the chart has been moved to. **Reset view** is in the toolbar. A gesture never opens a preview, also when it starts or ends on a person, and never zooms or scrolls the page. All three can be moved and zoomed while a preview is open; it moves along with its person, and a click or tap outside it closes it (also one on another person). Clicking the preview's text doesn't close it, so a name there can be selected. While a preview is open in the force graph, dragging a person moves the graph too. The force graph's hover card is for mice only. The fan chart and pedigree share `usePanZoom`; the force graph uses its library's zoom.
- **Resizing** (a turned phone, a resized window) keeps the mode, the focal person, the zoom, an open preview and what is in the middle of the chart. When the pedigree becomes compact or stops being so, its cards are laid out anew: the person nearest the middle stays there (or, if no longer shown, the nearest one who is), and turning back without having moved the chart restores the same view. A fan chart or pedigree the user hasn't moved is always shown from its start position: the whole fan fitted to the new size (and to a new number of generations), the pedigree with its focal person's card beginning at the middle.

### **6.8 Import & Settings Pages**

#### **6.8.1 GEDCOM Import (Settings → Data)**

There is no separate import page: the import is in Settings → Data, and `/import` redirects to `/settings#data`.

- **GEDCOM Upload**: Drag-and-drop file zone. Accepts `.ged` files.
- **Warning**: Clear destructive action warning ("This will replace all existing data. Git history is preserved.").
- **Progress**: After upload, connect to `GET /system/hydration/stream` SSE and show real-time progress bar (phase, percent, node count).
- **Completion**: On `complete` event, redirect to Dashboard with success toast showing node count.

#### **6.8.2 Settings Page**

- **System Status**: Live display of `GET /system/status` data — node count, edge count, hydration state, cache age, plus heap use, last hydration time and cache hit ratio (see 6.12).
- **Git Status, History Log, Snapshots**: see 6.12. Snapshots are created there ("New Snapshot" → `POST /system/snapshot`).
- **Cache Management** (admins): "Force Rebuild" button → a confirmation dialog (an alert dialog titled "Rebuild the graph from the data files?", saying every person and story is read again, the search index is rebuilt and the app is unavailable until it finishes; buttons **Cancel**, focused, and **Rebuild**) → `POST /system/rebuild`. The server replies once the graph has been rehydrated: the button shows "Rebuilding…" and stays disabled until the request settles, then a toast says "Graph rebuilt" (or that it failed). A Force Rebuild asked for while one is running, from here or the Command Palette, is ignored. (`client/src/shared/components/ForceRebuildDialog.tsx` and `client/src/shared/lib/useForceRebuild.ts`, shared with the Command Palette, §6.4.)
- **Data → Export GEDCOM** (every signed-in user; hidden for guests, who don't see Settings): "Download GEDCOM" fetches `GET /api/export/gedcom` and saves the file under the name in `Content-Disposition`. The note under it says the file includes private people. A failed export shows a toast (`503` while loading: "The tree is still loading. Try again in a moment."). The Command Palette's **Export GEDCOM** action does the same (`downloadGedcom`, `client/src/shared/api/gedcom.ts`).
- **Account** (when a login is configured; a named region): the signed-in username and role, a **Sign out** button (the same action as Sign out in the navigation, Section 6.2.2), and the change-password form. Guests have no Settings nav item and see only "Sign in to see settings" on the page (Section 6.14); they sign in from the navigation.

### **6.9 Stories Pages** *(implemented — Phase 5.1)*

#### **6.9.1 Stories Feed (`/stories`)**

Blog-feed view of all story Markdown files. Entry point from sidebar.

- **Layout**: Single-column feed, newest-first by default. Each entry is a `StoryFeedCard`:
  - Hero image (first story asset, if any) — 16:9, `object-cover`
  - Title (links to `/stories/:id`)
  - Date range (e.g., "1939–1945")
  - Excerpt (first 200 chars of body text)
  - Tagged people as `PersonChip` links (up to 5, then "+N more")
  - Tagged place (if present)
- **Sorting**: newest / oldest / alphabetical — segmented control.
- **Search**: Inline filter queries `GET /api/search?q=...` Stories category.
- **Create Story**: "New Story" button → opens `/stories/new` (editor in create mode).
- **Virtualization**: `@tanstack/react-virtual` for large story collections.

#### **6.9.2 Story Reader (`/stories/:id` — view mode)**

Clean reading experience for a single story.

- **Layout**: Centered column (max 720px), wide margins. Typography: `Merriweather` serif.
- **Header**: Title (an `h2`; the page's `h1` is the title in the top bar), date range, tagged places, tagged people as `PersonChip` row (from `people` frontmatter, auto-populated from @mentions on save).
- **Body**: Rendered by `MilkdownEditor` in `readOnly` mode (same component used for edit mode — keeps view/edit parity). `@N_xxx` mentions are decorated as inline chips with person's display name and HoverCard preview, via ProseMirror `Decoration.inline` + CSS `::before`.
- **Filmstrip**: Horizontal scrollable strip of all story assets at the bottom, marked `data-scroll-x` so it scrolls inside itself (Section 6.2.2). Each image: square thumbnail, `object-cover`. Click → lightbox (full `object-contain`).
- **Edit Button**: "Edit Story" is the page's primary action (Section 6.2.2) → switches to editor mode (same URL, `?mode=edit`). **Delete** is a secondary action.
- **Back link**: `← Stories` before the title in the top bar (`PageShell` `back`) leads back to where the story was opened from (Section 6.2.2 Back link), by default the feed (restoring persisted filter/sort); the top bar title is the story's title, truncated. There is no second breadcrumb bar under the top bar.

#### **6.9.3 Story Editor (`/stories/:id?mode=edit` or `/stories/new`)**

Rich WYSIWYG editing experience powered by **Milkdown Crepe**.

- **Unified layout**: Both view and edit modes use the same `max-w-[720px]` centered column width.
- **Editor**: Milkdown Crepe (`@milkdown/crepe`) with full feature set: ListItem (todo lists, bullets, ordered), LinkTooltip, ImageBlock, BlockEdit (slash commands + drag handles), Table, Toolbar (formatting bar), Cursor, Placeholder.
- **Frontmatter fields** (above editor in edit mode): Title (large serif input), Date, Place, Private toggle (Section 6.3.3). On one row where they fit; on phones the date and the place each have the page's width.
- **@Mentions**: Type `@` to open suggestion dropdown (queries `GET /api/search?q=`). Shows person name + birth year. Arrow-key + Enter selection. Inserted as `@N_xxx` in Markdown. While typing `@` a query using name fragments works (space-separated). Picking a person adds **no space** after the mention, so a comma, a full stop or "'s" can follow directly; a letter, digit, hyphen or `@` right after it, which would become part of the ID, gets a space put before it, however it gets there (typed, pasted, dropped, the next line joined to it).
  - In editor: `@N_xxx` text decorated as styled chips with person's name (via ProseMirror `Decoration.inline` + CSS `::before`). Names pre-fetched from `GET /api/people/:id` on load.
  - On mention click (readonly or editor): navigates to person's detail page.
  - On save: auto-extracted into `people` frontmatter array.
- **Asset Attachment**: Drag-and-drop onto editor — uploads via `PUT /stories/:id/media`, inserts `![name](/assets/filename)`.
- **Removing a photo** (filmstrip, edit mode): a dialog offers **Remove from story** (`DELETE /stories/:id/media/:filename`, the file stays in the asset gallery) and, for admins only, **Delete file** (`?permanent=true`). Either also strips the photo's inline image from the body. When **Delete file** keeps the file because something else still uses it (`fileDeleted: false`), the toast says so instead of "Photo deleted"; when the story no longer listed the photo (`404`, e.g. removed in another tab), the toast says only that. The story's own body does not keep the file: its inline images of it are stripped. Discarding an unsaved draft deletes the draft story (`DELETE /stories/:id`), which for admins also deletes its uploads that nothing else uses; the Discard dialog tells editors their uploads stay in the asset gallery. A viewer opening `/stories/new` sees "Story not found."
- **When a file is still used**: an asset file counts as used when a person's `assets[]`, an event's `assets[]`, a story's frontmatter `assets`, or an inline site-relative `/assets/<name>` reference in a story body names it (`src/core/assetRefs.ts`: Markdown links and images, including `<…>` destinations and escaped parentheses, reference definitions and `<img src>`; not URLs on other hosts). Every file deletion applies this rule: story media `?permanent=true`, admin story deletion, person media `?permanent=true` and `DELETE /api/assets/:filename` (whose `force=true` also strips the inline images). Deleting a file also removes its `_meta/assets.yaml` entry; if that cleanup fails, the deletion still completes and the error is logged.
- **Save**: `PUT /stories/:id` (or `POST /stories` for new). Auto-extracts @mentions → `people` array.
- **Auto-save**: Debounced 3-second auto-save while editing. Every save sends `If-Match` with the editor's base version; a `409` opens the Conflict dialog and pauses auto-save (Section 5.5).
- **Leaving with unsaved work** asks "Discard changes?", and reloading or closing the tab asks in the browser's own dialog, in the same cases: something typed and not saved, a photo on its way, or a new story's draft that is, or may be, on the server. Reading a story, or editing it with everything saved, never asks; nor does a new story with nothing typed, also when it starts with a mention of the person it was opened from.
- **Navigation**: the same back link and title as the reader (the title follows the title field as it is typed). **Save** (**Create** for a new story) is the primary action; **Discard** and **Delete** are secondary actions; the save state (`Saving…`, `Unsaved`, `Saved`) is the toolbar. On mobile, Save (Create) and Discard sit in a footer that stays visible while editing (`PageAction.footer`, above the on-screen keyboard), and Delete is in the "⋯" menu. The `@mention` suggestions stay inside the screen, above the line being typed when there is no room below it.

#### **6.9.4 Stories Feed behavior**

- **Whole-card click**: Entire `StoryFeedCard` container navigates to the story (not just title).
- **Sort/filter persistence**: Filter text and sort order persisted in Zustand (`storiesFeedFilter`, `storiesFeedSort`) — restored when user navigates back from a story.
- **Excerpts**: Plain text only — markdown formatting stripped server-side before truncation.

#### **6.9.5 Notebook Tab (Person Detail)**

- Milkdown Crepe editor (readonly until "Edit" is clicked). Renders via Crepe in readonly mode when not editing.

---

### **6.10 Asset Gallery Page (`/assets`)** *(implemented — Phase 5.4/5.4b/5.4c)*

Universal gallery of all files in the `/assets` directory.

- **Layout**: Grid of 4:3 aspect ratio cards (`object-contain`), its column count set by the width: 2 columns on mobile, 3 on tablet, 4–6 on desktop (as many as fit a minimum card width of 240 px; a container rule, so collapsing the navigation can add a column). Cards never overflow their column. Virtualized via `@tanstack/react-virtual`, with each row as tall as its tallest card; when the width changes, the rows are measured afresh and the picture at the top stays in view. A new search, filter or sort starts from the top.
- **Each asset card**: Thumbnail, filename overlay.
- **AssetDetailModal** (`AssetLightbox`): Click card to open the image with its metadata panel: side by side from `md` up; on mobile it fills the screen, stacked: the image above, the metadata below, scrolling, with the close button and Delete always in view. Keyboard navigation (←/→). Description edit, date_taken edit, person tag/untag via `PersonSearchCombobox`, orphan delete.
- **Toolbar** (the page toolbar, Section 6.2.2): Type filter (`all`/`image`/`document`), sort (name/size/date) with asc/desc toggle, backend-driven search (`?q=` searches filename, description, person names, story titles; the page's search field). **Upload** is the primary action.
- **Orphan Detection**: Assets not in any `person.assets[]` or story Markdown flagged as orphaned. `DELETE /api/assets/:filename` only allowed for orphans (guard).
- **Bulk Upload** (`BulkUploadDialog`): Drag-drop zone, image previews, shared metadata form (description, date, location via PlaceCombobox, people tagging). `POST /api/assets/upload` (multipart, multi-file, EXIF seed, dedup). After an upload with refused files the dialog stays open and names them with the reason; the file list is emptied, so nothing is sent twice.
- **API**:
  - `GET /api/assets` — `?q=`, `?type=image|document|all`, `?sort=name|size|date`, `?order=asc|desc`
  - `PUT /api/assets/:fn/meta` — `description` + `date_taken` (`caption` accepted as legacy alias)
  - `DELETE /api/assets/:fn` — file deletion (orphan guard)
  - `POST /api/people/:id/assets/link` — link existing asset to person
  - `DELETE /api/people/:id/assets/link/:filename` — unlink asset from person (removes from `person.assets[]` and `event.assets[]`)
  - `POST /api/assets/upload` — bulk upload with EXIF metadata extraction. A file of the wrong type or over 50 MB is listed in `rejected` with the reason, and the others are stored. The person, event and story `…/media` routes answer `413` (`FILE_TOO_LARGE`) for one over 50 MB; a JSON body over 1 MB gets a `413` too (`FST_ERR_CTP_BODY_TOO_LARGE`), and the client's message names the limit that applies. On all of them a file that is too large or cut off leaves nothing in `assets/`

---

### **6.11 Map View (`/map`)**

A global-overview map that treats the world as a stage for your family's events. Country and state/province polygons anchor the eye; major cities label the major orienting landmarks; events appear as a warm-amber heatmap glow when zoomed out and as type-colored pins when zoomed in. A bottom-docked time window lets the user "fly through history" — step-wise playback across the extent of the data.

#### Design intent

- **Self-hosted and offline-first by default.** The Map View must work on a laptop with no network connection. The basemap, fonts, and event data all live inside the LegacyGraph install. There are **no third-party CDN dependencies at runtime** — no Carto, MapTiler, Stadia, Protomaps API, or `demotiles.maplibre.org`.
- **Global overview, not street atlas.** The map answers "where has my family been across time?" not "which street did they live on?". Country, admin-1 (state/province), and major-city granularity is the goal; streets, POIs, and buildings are explicitly out of scope.
- **One-time bundle, no build step for the user.** Basemap data ships with the SPA build. There must be no `npm run basemap:build` requirement for end users.

#### Basemap

- **Source**: Natural Earth — public-domain, redistributable. Mixed 1:10m and 1:50m scales chosen per layer to balance fidelity against bundle size. Seven GeoJSON files shipped under `client/public/basemap/`:
  - `countries.json` — NE **1:10m** `ne_10m_admin_0_countries`, simplified to 30% retention. Kept properties: `NAME`, `ISO_A2`. *1:10m is required so fjord coastlines (Vancouver Island, Norway) and small island archipelagos (Hawaii, Canadian Arctic) read as their actual shapes; 1:50m collapses these to 5-vertex polygons.*
  - `country-labels.json` — derived from the same 1:10m admin_0 source via mapshaper's `-points inner` (pole-of-inaccessibility — guaranteed inside polygon, visually centered). Kept properties: `NAME`, `MIN_LABEL`. *Separate point source because rendering one symbol per polygon produces ~20 "Canada" labels for the Arctic Archipelago.*
  - `states.json` — NE **1:50m** `ne_50m_admin_1_states_provinces_lines` (interior boundaries only — no coastlines), simplified to 15% retention. No kept properties (the layer paints uniformly). *Lines variant is critical to avoid the "double-trace ghost" effect where state-polygon perimeters retrace the same coast as `countries` at a different scale, producing two visibly offset coastlines.*
  - `state-labels.json` — derived from NE **1:10m** `ne_10m_admin_1_states_provinces` polygons via `-points inner`. Kept properties: `name`, `min_zoom`. *Polygon source is the 10m variant so label points align with country geometry.*
  - `lakes.json` — NE 1:50m `ne_50m_lakes`, simplified to 50% retention. Kept properties: `name`. Rendered with the basemap `background` color so lakes appear as cutouts in the country fill — Great Lakes, Lake Victoria, Caspian, etc.
  - `places.json` — NE **1:10m** `ne_10m_populated_places_simple`, pruned at build time to `rank_max >= 4` (~6,800 of ~7,300 cities kept). *1:10m is required so major U.S. metros (San Francisco, Phoenix, Las Vegas, Reno) appear at all — the 1:50m `_simple` variant ships only ~243 places worldwide and excludes most state capitals. The prune is lossless at runtime: the city-label filter's rank threshold bottoms out at 4 at the zoom-8 basemap cap, so lower-ranked features could never render and would be pure payload + symbol-collision cost.* Kept properties: `name`, `pop_max`, `rank_max` (guarded by `basemapData.test.ts`).
  - `graticules.json` — NE 1:50m `ne_50m_graticules_15` (15° lines).
- **Pipeline**: a build-time script (`scripts/buildBasemap.ts`) downloads the Natural Earth shapefiles into `.tmp/basemap/`, then drives mapshaper via `npx --yes mapshaper@<pinned>` to produce each output (`-simplify <pct>% keep-shapes`, optionally `-points inner` for label sources, then `-filter-fields` and `-o format=geojson`). The script emits **plain GeoJSON only** — gzip happens at HTTP transport time via `@fastify/compress`, no pre-compressed `.json.gz` siblings. Output files are committed to git (~6 MB raw / ~1.5 MB gz total — well under the 30 MB raw / 6 MB gz budget) so end users do not need to run the script. mapshaper and shapefile are invoked via `npx --yes` and **not added to `package.json`** — keeps the dev install lean. The script runs only for upgrades to a newer Natural Earth release.
- **HTTP transport**: `@fastify/compress` is registered globally (`{ encodings: ['br', 'gzip'] }`) and gzips JSON responses on the fly. Vite dev gzips automatically.
- **Glyph stack**: Open Sans Regular is shipped at `client/public/fonts/Open Sans Regular/{range}.pbf` (256 PBF ranges, ~1.4 MB on disk; ~75 KB fetched per Latin-locale session). MapLibre lazy-loads only ranges that contain rendered glyphs. Source: a one-shot script (`scripts/buildBasemapFonts.ts`) shallow-clones the upstream `openmaptiles/fonts` repo's `gh-pages` branch (which carries pre-built PBFs) and copies the `Open Sans Regular/` directory. **No npm dependency** — the upstream `@openmaptiles/fonts` npm package ships TTF source + a fontnik build pipeline (heavy native deps), not the rendered PBFs. MapLibre's `style.glyphs` is the relative URL `/fonts/{fontstack}/{range}.pbf`.
- **Rendering**: MapLibre v5 reads the seven GeoJSON files via separate `geojson` sources (no tile server required). Day and night styles share identical layer structure (id + type + order) and differ only in paint colors — required for `setStyle({ diff: true })` patching. Layer order (drawn back-to-front):
  1. `background` — flat fill (palette: light `#e6eef5` / dark `#05090f`).
  2. `country-fill` — light `#f8f7f2` / dark `#0f1626`.
  3. `lake-fill` — same color as `background`, so lakes appear as water cutouts in the land.
  4. `country-boundary` — line, always visible.
  5. `state-boundary` — line, `minzoom: 3`.
  6. `graticules` — dashed line.
  7. `country-label` — `maxzoom: 5`. Per-feature filter `MIN_LABEL <= zoom + 2` so major countries clear at zoom 0 (USA `MIN_LABEL ≈ 1.7`) while tiny territories (Clipperton, San Marino, Andorra at `MIN_LABEL ≈ 7-8`) never clear inside the `maxzoom: 5` cap.
  8. `state-label` — `minzoom: 4`. Per-feature filter `min_zoom <= zoom` so large admin_1s (California, Quebec, NSW) appear early and tiny ones (Samoan villages, Caribbean parishes) only appear at higher zooms. Styled as atlas-watermark: `text-transform: uppercase`, `text-letter-spacing: 0.18`, muted color (`#9b937f` light / `#6b7891` dark), `text-opacity: 0.7`, plus `text-allow-overlap: true` + `text-ignore-placement: true` so state names always render and never push city labels aside.
  9. `city-label` — `minzoom: 4`. Per-zoom filter `rank_max >= interpolate(zoom, 4→11, 6→8, 8→4)` (NE's `rank_max` is *higher = more important*: NYC=14, SF=12, Elko=5). Collision priority: `symbol-sort-key: ['-', 0, ['to-number', ['get', 'pop_max'], 0]]` — MapLibre draws lowest sort-key first, so subtracting `pop_max` from 0 makes the most populous city render first and win automatic collision dedup over smaller neighbours (SF beats Oakland, etc.).
- **Style application**: theme toggling uses `map.setStyle(style, { diff: true })`. Because day/night styles share layer structure exactly (one `themedStyle(theme)` factory, no hand-maintained pair), MapLibre patches paint without re-fetching the GeoJSON sources or re-tessellating geometry — instantaneous re-style with no relayout flash.
- **Zoom range**: `minZoom: 0`, `maxZoom: 8` (hoisted as `BASEMAP_MAX_ZOOM` so the ctor cap and `fitBounds` cap can never drift). Beyond zoom 8 the Natural Earth geometry is unhelpful; the basemap explicitly stops there. The deck.gl event overlay still renders at any zoom.
- **No raster tiles, no PMTiles, no MBTiles**. The previous PMTiles direction was prototyped and rejected (135 GB planet build is wildly out of scale for our zoom range, and a self-hosted runtime tile reader is more moving parts than the dataset warrants).

#### Event overlay (deck.gl)

- **Libraries**: `@deck.gl/core`, `@deck.gl/layers`, `@deck.gl/aggregation-layers`, `@deck.gl/mapbox`. Mounted via `MapboxOverlay` so deck.gl layers composite with the MapLibre basemap.
- **Rendering modes (zoom-driven crossfade)**:
  - `zoom < 3`: `HeatmapLayer` glow over an **ember under-layer** (`events-embers` — a 1.5 px warm dot per event). The heatmap normalizes its color scale to the densest cluster in view, so isolated events land below its threshold; the embers are the visibility floor that keeps the sparse end of the dynamic range on the map.
  - `3 ≤ zoom < 5`: heatmap + embers fade out, individual pins fade in (`opacity` is a uniform — no GPU re-tessellation per fade frame).
  - `zoom ≥ 5`: `ScatterplotLayer` pins only — type-colored. Click → side drawer (bottom sheet on mobile) with event card, person chip, "Set as focal", "Open on Graph". *(A previous design jittered pin positions by ~25 m per hashed event id to make city-centroid stacks clickable; that was removed — at the zoom-8 basemap cap, 25 m is ~1/20 px, so the jitter was invisible and stacks remained un-clickable. Co-located events are instead disambiguated at pick time — see "Stacked events" below.)*
- **Stacked events**: events geocoded to the same place share one exact point, and the zoom-8 cap (~600 m/px) means stacks never spread apart visually — so a naive click can only ever reach the topmost pin. A pin click therefore runs `pickMultipleObjects` (4 px radius, depth 24, pins layer only) via the `MapboxOverlay`. One unique hit opens the event card directly; multiple hits open a **co-located event list** in the drawer (`"24 events at California"` — one row per event with its type color dot, type, person name, and year). Selecting a row shows that event's card with a back affordance to the list. `?event=` deep-links only a selected card; the list itself has no URL representation.
- **Heatmap weighting**: event type drives intensity. Birth/death/marriage = 1.0, engagement/occupation/residence/military_service/immigration/emigration/adoption ≈ 0.6–0.7, education/baptism/burial ≈ 0.5, census = 0.3, generic = 0.4. Keeps decadal census spikes from dominating real life events.
- **Dynamic range**: the heatmap auto-normalizes to the densest cluster in view, which used to erase everything sparse (a 20-event town next to a 500-event city fell below the render threshold; single events vanished entirely). Three coordinated measures fix this: the **ember under-layer** guarantees every event a visible dot at low zoom; the heatmap `threshold` is **0.01** (was 0.03) so faint areas aren't culled; and the warm-amber `colorRange` is **gamma-compressed** — most of the luminance ramp is spent on the low end so minor clusters read clearly while hotspots still saturate at the top stops. Change these only while comparing a sparse and a dense window side by side.
- **Heatmap radius**: `radiusPixels` is a **constant 40 px by design**. Zoom-interpolating it (an earlier `30 → 60 px` idea) was prototyped and rejected: changing `radiusPixels` forces `HeatmapLayer` to regenerate its weight texture on every zoom frame, producing visible choppiness in exactly the range users notice. A fixed radius keeps the glow stable across the zoom crossfade; the marginal anemia at very low zoom on 4K displays is an accepted trade-off for smooth interaction. `radiusPixels` must **not** be placed in `updateTriggers`.
- **Connected path**: when scope is `Focal person`, draws two stacked `PathLayer`s — a 5 px halo (background-toned, contrast-flipped per theme) and a 3 px stroke on top — through the focal's events in chronological order (birth → residences → death) above the pins. The focal's events are pre-computed once per `(events, focalPersonId)` change and reused across window/zoom updates.
- **Stable accessors**: `getFillColor`, `getRadius`, `getPosition`, `getWeight` are module-scope constants. The deck.gl `data` array uses prepared event objects (`prepareEvents` — `startYear`/`endYear` parsed once per data load) so window/zoom/theme changes do not force GPU vertex re-uploads. The prepared array is memoized on `events.data` (not `dataUpdatedAt`) so React Query's structural sharing keeps every downstream memo, GPU buffer, and heatmap texture identity-stable across refetches that return identical data. `updateTriggers` is set only on layers whose accessors genuinely close over reactive state (e.g. nothing in v1 — all reactive concerns are encoded into the `data` reference or `opacity` uniform).
- **Window-visibility filter runs on the GPU** (`DataFilterExtension`, `filterSize: 2`). Each event carries a static 2-component filter value `[endYear, startYear]` (pre-parsed in `prepareEvents`); the window becomes the per-component `filterRange` `[[windowStart, +B], [-B, windowEnd]]`, so an event passes iff its year interval overlaps the window. Undated events get `±B` sentinels (`B = 1,000,000`) so they pass every window; their visibility — like the event-type filter — is decided by a CPU filter over the prepared array, but both of those change only on explicit checkbox clicks. The payoff: **scrubbing and playback change only a uniform** — no CPU filter pass, no array allocation, no GPU attribute re-upload. The pins layer just re-draws; the heatmap re-runs its weight-aggregation pass (one GPU point-draw over unchanged buffers).
- **`FilteredHeatmapLayer`** (`layers/FilteredHeatmapLayer.ts`): deck.gl 9.3's stock `HeatmapLayer` is broken under `DataFilterExtension` in three ways, all because its aggregation runs in an internal `TextureTransform` rather than a layer draw: the dataFilter uniform block is never populated for the weights transform (aggregation silently unfiltered); a `filterRange` change never marks the weight texture dirty (glow frozen while pins filter); and the extension's `filterValues` attribute resolves `stepMode: 'dynamic'` → `'instance'` on the non-instanced weights draw (every vertex reads event[0]'s filter value — all-or-nothing rendering). The subclass patches all three; see its header comment before touching. Additionally `_subLayerProps: { 'triangle-layer': { extensions: [] } }` strips the extension from the heatmap's internal screen-space triangle pass, which has no per-event attributes and would otherwise discard every fragment.
- **Heatmap aggregation must not re-run per zoom step** — two invariants in `buildMapLayers`, both diagnosed from measured 200–250 ms frame stalls (M2, DPR 2) that made zooming choppy below zoom 5 while zoom ≥ 5 stayed at a flat 16.7 ms:
  - **`_subLayerProps` is a module-scope constant** (`HEATMAP_SUBLAYER_PROPS`), never an inline literal. It is not in `HeatmapLayer`'s `ignoreProps` set, so a new object identity per build makes `isAggregationDirty({ compareAll: true })` report `"props._subLayerProps changed shallowly"` → `dataChanged` → the 500 ms debounce is cleared and the weight aggregation re-runs *immediately*. Layers rebuild on every 0.5-zoom-step quantization below zoom 5 (`layerZoom = Math.min(zoom, 5)`), so this cost 6 stalls per 2.5-zoom-level sweep; a stable reference reduces that to the single debounced aggregation after the zoom settles.
  - **`weightsTextureSize` is 1024**, not the 2048 default (`HEATMAP_WEIGHTS_TEXTURE_SIZE`). `HeatmapLayer` reduces the weights texture to a 1×1 max by drawing `weightsTextureSize²` point vertices that all blend-max into a single texel, so the raster ops fully serialize: 2048 → 4,194,304 vertices ≈ 200 ms of pure GPU time per aggregation (no JS long task — the main thread is idle while ~13 frames drop). 1024 measured ~50 ms. Do not raise it; lowering further buys nothing (512 and 256 also measured ~50 ms) and shrinks the cached world-bounds margin (`textureSize * 2 / viewport.scale`), which makes zoom-out escape its bounds and re-aggregate more often.
  - Why zoom ≥ 5 was always smooth, for contrast: `layerZoom` is clamped at 5, so the `layers` array stays referentially stable → no `setProps`, no heatmap update, zero aggregations (measured), and the layer is `visible: false` so it is not drawn either.

#### Time window + playback

Bottom-docked, mobile-expandable.

- **Dual-handle range slider** over `[extentStart, extentEnd]` (auto-fit from the loaded events). Implemented with `@radix-ui/react-slider` in range mode (Radix is already a dep). The user moves either handle to widen, narrow, or shift the window. Thumbs snap to **1-year** increments regardless of granularity (`minStepsBetweenThumbs: 1` → minimum window width 1 year).
- **Step ≠ width.** Two distinct per-granularity constants live in `timeStore.ts` and must not be conflated (a historical bug did): `STEP_YEARS` (**1 / 10 / 100** — how far one playback tick or arrow key moves the window; exactly what the "1 yr / 10 yr / 100 yr" step labels say) and `GRANULARITY_WIDTH` (**5 / 20 / 100** — the *default window width* used only when seeding).
- **Step playback advances both handles by one `STEP_YEARS` unit per tick, preserving the *current* width** (i.e. whatever the user has just dragged the handles to). The advance is computed by the pure `advanceWindow()` (unit-tested), which also **clamps the step to the window width** — a 100-yr step with a 5-yr window advances 5 years per tick, so playback never jumps past years the window has not shown. The width is read fresh from `useTimeStore.getState()` inside the interval, so a user dragging a handle mid-playback immediately changes step behavior on the next tick.
- **Default window seeding**: when `initWindowForExtent(min, max)` runs (gated by `extentSeeded`, see below), the initial window is `[min, min + GRANULARITY_WIDTH[granularity]]`, **not** the full extent. This guarantees there is something to "fly through" — a 200-year-wide window over a 200-year extent would render a static heatmap and defeat the time-travel UX. A window deep-linked via `?t=&t_end=` is seeded with `seedWindowFromUrl()`, which sets `extentSeeded` so the extent init after the first data load cannot clobber it.
- **Event-count context strip**: an 80-bin histogram of event counts across the extent renders directly above the slider track (`computeYearHistogram`, unit-tested), so the user can see where in time the data lives before scrubbing or playing. Range events count in every bin their interval overlaps (the same overlap semantics as the window filter); undated events are excluded. Bars are muted (`bg-muted-foreground/25`), sqrt-scaled with a minimum bar height so sparse bins stay visible next to dense ones, and purely decorative (`aria-hidden`, no hover — the slider is the interaction). It reflects the event-type/undated filter, not the time window.
- **Readouts**: the extent min/max render as small muted labels at the track ends; the current window renders as a centered readout under the slider (`1880 – 1910 · 30 yrs`). (A previous layout put the *window* bounds where axis extent labels normally sit, which read as the timeline's range.)
- **Speed**: `0.5×` / `1×` / `2×` / `4×`. Step and Speed selects carry visible labels and real tooltips (shared Tooltip component, not `title` attributes).
- **Loop toggle**: when on, playback wraps to `extentStart` after passing `extentEnd`; when off, playback stops at the end.
- **Step-wise playback** (not continuous): `setInterval` advances the window by one step per tick (year ≈ 2 s/tick at 1×, decade ≈ 1 s, century ≈ 0.8 s). Each tick is a GPU filter-uniform update (see event overlay), so tick cost is independent of event count.
- **Scrub** pauses playback; no auto-resume. **The map updates live during the drag**: `TimeSlider` keeps the thumbs glued to the pointer via local React state and pushes the pending `[start, end]` into `useTimeStore` at most once per animation frame (rAF-throttled). Live updates are affordable because a window change is a GPU filter-uniform swap (see above), not a data rebuild. `onValueCommit` (Radix's pointer-release event) cancels any pending rAF and commits the final value.
- **Keyboard**: `Space` toggles play, `←` / `→` step the window by one `STEP_YEARS` unit, `Shift+←/→` jumps 10 units. The window-level handler ignores key events when focus is on a form control, button, or slider thumb — buttons/selects own Space/arrows natively, and Radix handles arrow keys on its thumbs (per-thumb, 1-yr steps).
- **"Show undated" toggle**: events with `sort_date == null` become visible and the window is ignored for them.
- **Range events** (residence, occupation, military_service, …) are visible whenever `[sort_date, sort_end_date]` overlaps the window.

#### Filters and scope

- **Scope control**: `Everyone` / `Focal person` / `Focal lineage`. Shares `useFocalStore` with the Graph page so focal state round-trips bidirectionally. `Focal lineage` = direct ancestors + direct descendants + spouses of every lineage member (siblings/cousins excluded). Lineage walks the `child_of` edge regardless of the relationship's `type` — so adopted-in / adopted-out chains and step-relations *are* included if the underlying `child_of` edge exists. (Granular filtering by relationship subtype is out of scope for v1.)
- **Scope persists across focal changes.** Switching the focal person on the Graph page does not wrench the user's selected scope on the Map page out from under them — `useMapPrefsStore.scope` is independent of `useFocalStore.focalPersonId`.
- **Event-type filter**: lives in `MapToolbar` as a collapsible **"Event types" popover in the page toolbar** (`MapToolbar` is the map's `PageShell` toolbar, Section 6.2.2; there is no separate `MapLegend` overlay). This popover doubles as the map's legend: one row per `EVENT_TYPES` member with a color swatch (from `TYPE_COLORS`) and a checkbox, plus `All` / `None` quick buttons at the top. The trigger button shows a `<count>/<total>` badge when a filter is active. Backed by `useMapPrefsStore.eventTypes` (`null` = all types visible, an array = explicit filter set; empty array = nothing visible). Toggle semantics:
  - Clicking a type when `eventTypes === null` switches to "all types except clicked".
  - Clicking otherwise toggles set membership.
  - When toggling produces a set equal to all event types, `eventTypes` collapses back to `null` (keeps the URL/store shorter and means the heatmap is unfiltered).
  - `All` resets to `null`; `None` sets to `[]`.
- The filter is applied alongside the time-window filter inside `MapView`'s `visible` `useMemo` against a `Set<EventType>` for O(1) per-event cost. The focal `PathLayer` is intentionally unfiltered — the focal path is a structural feature, not a per-event view.
- **Fly-to**: `map.fitBounds` on every scope or focal change, using the bounding box of the filtered data. Does **not** re-fire on React Query refetches; gated by a ref keyed on `${scope}:${focalPersonId}`, so events added or removed meanwhile don't move the camera either. One exception: when the camera was sent to events that were being refreshed at that moment, it goes to the refreshed ones if they cover another area, unless the user has moved the map since. `maxZoom` for fitBounds is 8 to match the basemap cap. Coming back to the map with the scope and focal person it was left with (the back link, the navigation) restores its camera instead (`client/src/shared/lib/mapCamera.ts`, in memory: a reload or a shared link shows the whole scope); **View on map** always shows the whole scope.

#### Day/night themes

Map style follows `useUIStore.theme`. Both styles live in `client/src/features/map/styles/` and differ only in paint colors; layer structure is identical so `setStyle({ diff: true })` patches paint properties without re-fetching sources.

#### State stores

Map state is split across three Zustand stores by lifetime, with the URL as a fourth weaker persistence surface. Each store has a single, well-bounded responsibility:

- **`useFocalStore`** (`client/src/shared/store/focalStore.ts`, persisted to `legacy-graph-focal-v1`) — the shared focal person, read and written by both the Graph and the Map. Cross-feature state, not map-specific.
- **`useMapPrefsStore`** (persisted to `legacy-graph-map-prefs-v1`) — `scope`, `granularity`, `speed`, `loop`, `eventTypes`. User preferences that should survive reloads and follow the user across sessions.
- **`useTimeStore`** (in-memory only, seeded from the API extent on first data load) — `windowStart`, `windowEnd`, `extentStart`, `extentEnd`, `extentSeeded` (boolean — `false` until the first successful seed, `true` thereafter; replaces the brittle "is extent still at defaults?" heuristic), `showUndated`, `isPlaying`. Per-session view state; deliberately not persisted so reloading does not strand the user mid-playback at a stale window.
- **URL search params** (fourth, weakest layer) — On mount, `MapView` boots store values from `?scope=&person=&t=&t_end=&g=&speed=&play=&loop=&event=` (read imperatively off router state, not via a reactive subscription). After boot, `MapView` subscribes only to `?event=` (`useSearch` with a `select`) — subscribing to the whole search object would re-render the component on every debounced URL write-back, i.e. every playback tick. A debounced effect (200 ms) writes store changes back via `navigate({ replace: true })`. **`?event=` is written and cleared synchronously** (not via the debounced effect) on drawer open/close to avoid a race where the URL still says `?event=X` after the user has just closed the drawer. **`t` and `t_end` are omitted from the URL when the window equals the extent**, keeping a clean URL for users who haven't scrubbed. The URL is the share/restore surface; the stores are the runtime source of truth.

#### Backend

- **Endpoint**: `GET /api/map/events` returns `{ events: MapEvent[], extent: { minDate, maxDate, bbox } }`.
  `MapEvent` = `{ id, person_id, person_name, type, lat, lng, sort_date, sort_end_date, has_assets, place_name }`.
- **Query params**: `?person=N_xxx` and `?lineage=N_xxx` are mutually exclusive (400 if both given); `?lineage` uses `GraphLogic.getLineage()` (ancestors + descendants + spouses). For a guest the walk stops at private people (`exclude`): they are not included, and neither is anyone reachable only through them (§6.14). Events whose `location` lacks `lat`/`lng` are skipped.
- **No persisted data changes** — reads from already-geocoded `lat`/`lng` on Place objects (populated by GeocodingService, Phase 3.15) plus `end_date`/`sort_end_date` (added in Schema 5.1).
- **Response cache**: a 32-entry in-memory LRU keyed by scope (`'all:_'`, `'person:N_xxx'`, or `'lineage:N_xxx'` — derived from the route's mutually-exclusive `?person` xor `?lineage` querystring) short-circuits repeated `forEachNode` walks. The cache is invalidated wholesale by subscribing to `GraphEngine`'s `'graph-updated'` event, which fires after every hydration completion and every successful hot-patch. A monotonic generation counter guards against an in-flight request memoizing a stale response after a mid-computation invalidation: `myGen = gen` at request start; `cache.set(...)` only if `myGen === gen` at request end. Worst-case freshness is bounded by hot-patch latency (≤ a few hundred ms); LRU bound prevents unbounded growth across many distinct focal ids.
- **Tests**: `tests/api/MapEvents.test.ts` covers — (a) `200` with no params returns all geocoded events, (b) `400` when `person` and `lineage` are both passed, (c) `404` when an unknown id is passed, (d) bbox math is correct over a fixture, (e) undated events are included in `events` but excluded from `extent.minDate`/`maxDate`, (f) cache invalidation fires when a hot-patch updates a person's events.

#### Deep-link contract

`/map?scope=focal&person=N_xxx&t=1880&t_end=1900&g=decade&speed=2&loop=1&play=1&event=<personId>:<eventId>` — full state round-trips. The event is named with its person because a marriage is on both partners with one id (`mapEventKey`); a link with only an event id still works. The URL is updated via `navigate({ replace: true })` when stores change (debounced 200 ms), with `?event=` written/cleared synchronously on drawer open/close. `?t=&t_end=` boot through `seedWindowFromUrl()`, which marks the window as seeded — without that, the extent init after the first data load would overwrite the deep-linked window with the default seed. When `?event=<id>` is present and the events query has resolved, the matching event opens in the EventDrawer **once on mount** (not on every `search.event` change — closing the drawer would otherwise cause the effect to re-open it).

#### Empty-state and loading-state

- **Loading**: while the events query is pending, a translucent overlay reads "Loading events…" centered on the map.
- **Empty**: when `events.data.events.length === 0`, an inline card overlays the map with "No events with coordinates yet" and a link to `/settings` → Geocoding.

#### Mobile (< 768 px)

- The map's toolbar (scope buttons, focal-person picker, event-type filter) is the toolbar row below the top bar (Section 6.2.2): the focal-person picker full width, then the scope buttons and the event-type filter as scrollable chips.
- Time slider stays bottom-docked. It and the drawer are inside the app frame, which pads for the safe areas (Section 6.2.2), so they are clear of the bottom inset without adding it again. Its controls wrap when they don't fit.
- **Event drawer is a 40 dvh bottom sheet (`h-[40dvh]`) with a swipe-down handle** — a small horizontal pill at the top of the drawer, draggable; pointer-down + drag-down ≥ 80 px dismisses the drawer (`DISMISS_THRESHOLD = 80` in `EventDrawer.tsx`). The open drawer, the time window and the map's zoom and centre are kept when the phone is turned; from `md` up the drawer is a panel at the right. Implemented as a plain positioned `aside` (no Radix Dialog) using Pointer Events with `setPointerCapture` so the drag tracks past element boundaries.

#### Nav + palette

The navigation's Map item (Globe icon) links to `/map`. The Command Palette (`/` or Cmd+K) includes "View Map" and (when a focal is set) "Show focal lineage on Map".

#### File layout

```
client/src/features/map/
  MapView.tsx          Top-level component
  MapToolbar.tsx       Map's page toolbar (PageShell `toolbar`, Section 6.2.2):
                       scope buttons (Everyone / Focal person / Focal lineage),
                       the shared FocalPersonPicker, and the collapsible
                       "Event types" filter popover that doubles as the legend.
                       (No separate MapLegend component — superseded by this popover.)
  TimeSlider.tsx       Dual-handle Radix slider + playback controls
  EventDrawer.tsx      Side drawer (desktop) / 40 dvh bottom sheet (mobile);
                       list mode for co-located events + single-event card
  api.ts               useMapEvents React Query hook
  constants.ts         BASEMAP_MAX_ZOOM (single source of truth for ctor + fitBounds caps)
  eventTypes.ts        EVENT_TYPES, EventType, TYPE_COLORS, TYPE_WEIGHTS registry
  prefsStore.ts        Persisted Zustand store (scope, g, speed, loop, eventTypes)
  timeStore.ts         In-memory Zustand store (window, extent, extentSeeded, …)
  types.ts             MapEvent, MapEventsResponse, Granularity, Scope, Speed
  layers/
    buildMapLayers.ts  Pure builder (renamed from useMapLayers — not a hook);
                       prepareEvents, GPU time-filter encoding (getTimeFilterValue,
                       timeFilterRange, YEAR_SENTINEL)
    FilteredHeatmapLayer.ts  HeatmapLayer subclass fixing DataFilterExtension
                       support (see its header comment)
  styles/
    themedStyle.ts     themedStyle(theme): StyleSpecification — single source
                       of truth for layer structure; day.ts and night.ts
                       are one-line wrappers calling themedStyle('light'|'dark').
    day.ts             dayStyle = () => themedStyle('light')
    night.ts           nightStyle = () => themedStyle('dark')
client/public/
  basemap/             countries.json, country-labels.json, states.json,
                       state-labels.json, lakes.json, places.json,
                       graticules.json
  fonts/Open Sans Regular/  256 PBF glyph ranges
scripts/
  buildBasemap.ts      One-shot build script for basemap GeoJSON (devs only)
  buildBasemapFonts.ts One-shot script that vendors Open Sans Regular PBFs
                       from openmaptiles/fonts gh-pages (devs only)
src/api/routes/
  map.ts               GET /api/map/events with LRU cache
tests/api/MapEvents.test.ts                                    backend route (LRU cache, validation, bbox math)
tests/e2e/map-snapshots.spec.ts                                visual regression harness (10 baselines, run via `npm run test:visual`)
client/src/features/map/styles/styles.test.ts                  light/dark layer-shape contract (required for setStyle({diff:true}))
client/src/features/map/layers/buildMapLayers.test.ts          layer ids/visibility, crossfade band, focal-path halo+stroke ordering, jitter determinism
client/src/features/map/timeStore.test.ts                      granularity-sized seed, no-reset on subsequent calls, isEventInWindow cases
playwright.config.snapshots.ts                                 separate config for visual harness — assumes running dev servers
tests/e2e/map-perf.spec.ts                                     zoom-perf trace harness (scripted zoom via window.__map, DevTools profiles)
playwright.config.perf.ts                                      separate config for the perf harness — run manually, not in CI
tests/e2e/map.spec.ts                                          user-flow E2E (not yet written — deferred until UX polish settles)
```

#### Explicit non-goals

The Map View is deliberately bounded. The following are **not** part of v1 and proposals to add them should be weighed against the "global overview, not street atlas" framing:

- **Street-level rendering.** The basemap stops at country/admin-1/major-city detail by design. Streets, buildings, and POIs add visual noise that competes with the event data.
- **3D globe projection.** MapLibre v5 supports it; we chose flat Mercator for clarity and rendering performance.
- **Historical basemaps** (e.g., 1800-era political boundaries that follow the time slider). Genuinely valuable but out of scope; would require a per-decade tile pipeline.
- **Collateral lineage** (siblings, cousins, in-laws beyond direct spouses). The "Focal lineage" scope is intentionally narrow — direct ancestors + direct descendants + spouses only — to keep the migration story readable.
- **Shareable playback recordings** (GIF/MP4 export of a playback session). Worth considering later; not v1.
- **User-uploaded basemap layers** (custom polygons, historical map overlays). Out of scope for v1.

---

### **6.12 Settings Page — Git History & Recovery** *(implemented — Phase 5.8)*

The Settings page is the primary surface for the git history/recovery UX. It is restructured into four sections:

#### **Section 1 — System Status** *(existing, extended)*
Existing cards (hydration state, node count, edge count, cache age) plus:
- Heap usage mini progress bar: `[====----] 42 MB / 120 MB` (used / V8 heap limit, `role="progressbar"` labelled "Heap usage") — amber when `heapWarning: true` (>75% of heap limit), red from 90%.
- `hydrationDurationMs`: "Last hydration: 1.2s" (muted).
- `cacheHitRatio`: "Cache: 94% hit" (muted).

#### **Section 2 — Git Status**
Backed by `useGitStatus()` hook → `GET /api/system/git-status`. Polls every 5s when dirty/pending, 30s when clean.

- **Branch badge**: `GitBranch` icon + branch name (monospace, max 16 chars, truncated with `…`).
- **State badge**: Green "Clean" / Amber "Dirty" / Amber "N pending" (when `hasPending: true`).
- **Pending files list** (collapsible, shown when `hasPending: true`): human-readable labels from `pendingFiles[]` — e.g., "Johann Bach", "Anna Magdalena Bach". Helps the user understand what is queued before pressing "Commit Now".
- **Last commit line**: `{message} — {relative time}  [{shortHash}]` (muted text below the badges).
- **"Commit Now"** button + optional `<Input>` for a custom commit message (≤ 1000 characters). Button disabled when `!hasPending`. Calls `POST /api/system/commit` with optional `{ message }`. On success, invalidates `gitStatus` and `gitLog` queries and shows a success toast ("Changes committed", or "Nothing to commit" when `committed: false`). Editors and admins only; viewers see the status without the button.
- **Detached HEAD** (`branch: null` with a last commit): an amber `role="status"` box saying new changes are not on a branch. Admins get a **Create branch** form (name input + button) → `POST /api/system/branch { name }`; the server's error (e.g. `400 INVALID_NAME`, `409 BRANCH_EXISTS`) shows under it, and success toasts "Now on branch {name}". Others are told an admin can create one.
- **Freshness**: besides polling, every settled mutation invalidates `gitStatus` (a `MutationCache` hook on the app's `QueryClient`), so the navigation's dot appears right after an edit.

#### **Section 3 — History Log**
Backed by `useGitLog({ limit: 20, offset })` → `GET /api/system/git-log`. Paginated. The query is keyed by the HEAD that `useGitStatus()` reports, so the log refetches as soon as the status sees a commit made elsewhere (the automatic commit after an edit, another user).

- Paginated list (20/page) of commits.
- Each **row**: short hash (monospace), commit message (truncated), author, relative time, file count. Rows are expandable.
- **Pagination**: `Newer` / `Older` buttons with "Page N of M".
- **Expanded row** (lazy-fetches `GET /api/system/git-log/:hash` on first open):
  - Author with email and the full date.
  - Per-file list with `+` (added, emerald), `M` (modified, amber), `-` (deleted, red) prefix and file path.
  - If `truncated: true`, shows `"...and {N - 50} more files"`.
  - **"Restore to this commit"** button (admins only) → opens `RestoreDialog` in `scope: 'full'` mode.

#### **Section 4 — Snapshots**
Backed by `useSnapshots()` → `GET /api/system/snapshots`.

- **"New Snapshot"** button (editors and admins): opens snapshot dialog with name field + optional `description` field. Calls `POST /api/system/snapshot`. A server error (e.g. `400 INVALID_NAME`) shows in the dialog, which stays open. This replaces the old "Create Snapshot" button under Cache Management (which is now admin-only, holding Force Rebuild).
- **Snapshot grid**: cards sorted newest-first. Each card shows:
  - Snapshot name (bold)
  - Creation date (formatted)
  - Linked commit: short hash (monospace badge) + first line of commit message (muted, truncated)
  - **"Restore"** button (admins only) → opens `RestoreDialog` in `scope: 'full'` mode with `ref: snapshot.name`.
  - Tagger name, and the tag message when it is not the default `Snapshot: <name>`.
  - **"Delete"** button (destructive icon, admins only) → `DELETE /api/system/snapshots/:name` with confirmation toast.

#### **`RestoreDialog` component** (`client/src/shared/components/RestoreDialog.tsx`)
Shared by both the History Log and Snapshots sections, and by the Person Detail History tab:

- **`scope: 'full'`** — full-repo restore:
  > "This will restore ALL files to the state at `[commit/tag]` from `[time]`. Uncommitted changes are committed first, so they stay in history. The repository will enter detached HEAD state, and the graph will be rebuilt automatically."
  > [Cancel] · [Restore to this commit]

  Post-restore: server returns `{ rebuildTriggered: true }`; the client invalidates every query, shows a toast pointing to Create branch in Settings, and navigates to `/` (Dashboard). The `HydrationProgress` overlay re-appears: when `GET /system/status` reports `loading` after the overlay had reached `ready`, it reconnects to `GET /system/hydration/stream`. An overlay that gave up (`dismissed`, after three failed stream connections) does not reconnect while the server is still loading, which would retry for the whole load; it returns to `ready` when the status does, so a later rebuild reconnects.

- **`scope: 'person'`** — single-person restore:
  > "This is **safe**: a new commit will be created with the restored data. Your commit history is fully preserved. Marriages and divorces it adds, changes or removes change on the partners' pages too, except that a partner keeps those already on their own page at that time."
  > Shows a **semantic diff preview** (fetched from `GET /api/system/git-log/:hash`): a "What changes" table comparing the person now (from the loaded person) with the person's YAML in that commit (`after` of the file `people/…/<id>.yaml`, parsed with `js-yaml`): name, sex, born, died, event count, asset count, parent count, changed rows highlighted (`client/src/shared/lib/personSnapshot.ts`). Not a line-by-line diff; aimed at non-technical users. When the commit's file list does not include the person (over 50 files) or the YAML is not a person, it says no preview is available and the restore is still offered.
  > [Cancel] · [Restore this person]

  Post-restore: invalidates every cached person, people list, search, graph data, stats, the person's history, the git log and git status — no full rebuild. A server error (e.g. `404 PERSON_NOT_IN_REF`) shows in the dialog, which stays open.

#### **Person Detail — History Tab** (`client/src/features/people/PersonDetailPage.tsx`)
A 4th tab added to the right Context Panel alongside Assets / Notebook / GEDCOM:

- Backed by `usePersonHistory(personId, { limit: 10, offset })` → `GET /api/people/:id/history`.
- Compact commit list (10/page; sized for the narrow panel).
- Each entry: short hash (monospace), semantic commit message, author, relative time; the newest is marked "latest". Like the History Log, the query is keyed by HEAD, so new commits appear. The tab is keyed by person (`key={person.id}`): moving to a relative starts on page 1, and Restore is disabled while the previous page's list is still shown.
- **"Restore this version"** button per entry (admins only) → opens `RestoreDialog` in `scope: 'person'` mode.
- Simple `Newer` / `Older` pagination buttons (no full pagination component — panel is too narrow).

#### **Sidebar Dirty Indicator** (update to Section 6.2.2)
The Settings navigation entry is enhanced, in every form of the navigation (icon rail, labelled desktop rail, mobile drawer):
- Amber dot badge on the Settings gear icon when the repository is dirty or has pending writes; the link's accessible name becomes "Settings (uncommitted changes)".
- The current branch name (muted monospace, truncated at 16 chars, "HEAD" when detached; once the repository has a commit): in the tooltip on the icon rail, followed there by "• uncommitted changes" when the dot is shown; as muted text next to the label where labels show (the labelled desktop rail and the drawer).
- Data sourced from the shared `useGitStatus()` TanStack Query cache — no extra API calls, no prop drilling.

---

### **6.14 Private Mode & Guest Mode** (Phase 5.6)

- **Private flag**: a person has an optional `private: boolean` (absent means `false`; the file only gets the key once it has been set). Editors set it with the lock toggle in the Identity Panel (§6.5.2), which saves `PUT /api/people/:id { private }`. A story's frontmatter `private` (§3.3) works the same way for stories.
- **Who sees what**: signed-in users (any role) and everyone when auth is off see all people and stories, private or not, and the client marks private ones with a lock icon. Only **guests** are affected.
- **Guest access** is off by default. An admin turns it on with `guest_access: true` in `/_meta/auth.yaml`, or in Settings → Users (`PUT /api/auth/guest-access { enabled: boolean }`, admin only, written through `AuthStore.update` and applied at once, no restart; `409 AUTH_NOT_CONFIGURED` with auth off). With it on, a request **without a session cookie** to a guest route is let in as a guest (read-only). A request with an invalid or expired cookie still gets `401 INVALID_TOKEN`, so a signed-in user whose session ended is sent to sign in, not dropped silently into the guest view: `GET /api/auth/session` reports such a cookie as `sessionExpired: true`, and the client shows the login page (with **Continue as guest**, which signs out first to clear the cookie). With it off, nothing changes: guest requests get `401 UNAUTHORIZED` as before.
- **Guest routes** (an allowlist: route `config.guest: true`; every other route gets `401 UNAUTHORIZED` for a guest, so the client offers to sign in): `GET /api/people`, `GET /api/people/:id`, `GET /api/search`, `GET /api/graph`, `GET /api/stats`, `GET /api/map/events`, `GET /api/stories`, `GET /api/stories/:id`, `GET /api/assets`, and static files under `/assets/`. Guests never reach history (`/api/system/git-log*`, `/api/people/:id/history`: diffs would reveal private people), git status, snapshots, users, geocoding, places, GEDCOM export (`GET /api/export/gedcom`, §5.3) or any write.
- **What guests are shown** (`src/core/privacy.ts`, applied per route; the private set is every person node with `private: true`):
  - Private people are left out of `GET /api/people` (and `totalCount`), `GET /api/search`, `GET /api/graph` (with every edge that touches them), `GET /api/map/events` (a `?lineage` walk stops at them, so relatives reachable only through a private person are left out too), and the counts of `GET /api/stats` (`totalPeople`, and `totalFamilies` counts only couples with no private partner).
  - `GET /api/people/:id` for a private person returns `404 PERSON_NOT_FOUND`, exactly as for an id that does not exist.
  - In a public person's response, every reference to a private person is replaced by the placeholder id **`N_private`**: `relationships.parents[].id`, `events[].partner_id` and `events[].household_id`, and `_computed` (`currentSpouse.id`, `allSpouses[].id`, `siblings[]`, `children[]`). `@N_…` and `[[N_…]]` mentions of private people in `scrapbook_md` become `@N_private` (`[[N_private]]`). Mentions are matched as the editor saves them too — Milkdown escapes `_` as `\_` (`@N\_…`, and brackets as `\[\[…\]\]`) — so an escaped mention is redacted like a plain one (`src/core/mentions.ts`). `_gedcom` is left out of guest responses entirely (it can hold anything from the original file). The client shows `N_private` as **"Private Individual"**, without a link or hover card.
  - Private stories are left out of `GET /api/stories` and story search results, and `GET /api/stories/:id` returns `404 STORY_NOT_FOUND`. In public stories, mentions of private people become `@N_private` in `content`, and `mentions`, `metadata.people` and the list's `people` drop them; excerpts name them "Private Individual" (the excerpt's name lookup never names a private person to a guest). A person's timeline leaves out private stories.
  - **Search**: mention ids are stripped from scrapbooks and story content before they are indexed (`SearchService.indexPerson`/`indexStory`), so no record is found through the id of a person it mentions (whose name and birth year the id contains); people are found by their own names, places and text.
  - **Other public routes**: `GET /api/system/status` and the hydration stream leave out graph node and edge counts without a valid session (§5), so a guest cannot compare them with `GET /api/stats`. Files under `/assets/` are sent `Cache-Control: private, …` so a shared cache cannot hand a hidden file to a guest.
  - **Performance**: the private set (`privacyView`) is computed once and reused until the graph changes (`guestPrivacyView`, invalidated on `GraphEngine`'s `graph-updated` event), not on every guest request.
  - **Files**: a file linked to a private person (their `assets` or any of their events' `assets`) or to a private story (frontmatter `assets`) is hidden from guests: left out of `GET /api/assets` and out of public people's `assets` and `events[].assets`, and `404` under `/assets/`. In `GET /api/assets`, each file's linked people leave out private people.
  - **Marriages and divorces with a private person** are kept the same on both partners (§5.5), so what a public person's copy says may come from the private one's page. Guests see only its type, status and dates: `description`, `location`, `site_name` and `assets` are left out, its files are hidden like those of a private person, it is not on the map, and its places find nothing in search, nor in the story list's search through the people a story mentions (`hidesDetails`, `PrivacyView.withPrivatePartner`; the search index has the places of marriages and divorces in a field of their own). The same goes for a partner who isn't in the graph (deleted, or their file can't be read), who may have been private: guests see `N_private`, not the id.
  - Free text (names typed into a story or scrapbook, file names, descriptions) is not rewritten: keep private details out of public text.
- **Client**: `GET /api/auth/session` returns `guestAccess` (whether guest access is on) and the client treats a signed-out visitor as a guest when it is (`isGuestSession`): the app opens read-only instead of the login page (every edit, upload, import and admin control hidden, as for a viewer; the person page has no GEDCOM or History tab; Settings shows only "Sign in to see settings"), and the navigation shows **Sign in** where Settings and Sign out would be. Sign in opens the login page, which offers **Continue as guest**. A session that ended (`sessionExpired`) is not treated as a guest: the login page is shown, and its **Continue as guest** calls `POST /api/auth/logout` first, so the stale cookie is cleared and the guest view's requests are not refused (`authGateView`, `client/src/shared/api/auth.ts`). A `401` re-checks the session as before, so if guest access was turned off the login page appears. Signing in drops every cached query, so nothing fetched as a guest is shown to the signed-in user; signing out does the same and, with guest access on, returns to the guest view. A private person's page reads "Person not found." (a `404` is not retried). Settings → Users has a **Guest access** checkbox for admins. The Identity Panel's lock toggle (`Mark private` / `Private: hidden from guests`) is shown to editors, and to viewers as a read-only badge when the person is private; stories keep their existing lock badge.
- **"Living Surname" anonymization** *(planned, not implemented: PROGRESS.md Phase 6 item 4)*. Builds on Phase 5.6 (done): it reuses the guest routes, `privacyView` and the `N_private` redaction in `src/core/privacy.ts`, and changes only what a **guest** sees; signed-in users and auth-off installs are unaffected, and so is GEDCOM export (not a guest route, §5.3).
  - **Who**: a person with `private: true` and no `death` or `burial` event ("living private"). A private person with either event stays hidden exactly as above.
  - **Changes for living private people**:
    1. **References** in public responses (parents, spouses, children, siblings, `partner_id` / `household_id`, scrapbook and story mentions, story excerpts) read **"Living <last name>"** (e.g. "Living Smith"; "Living" alone when the primary name has no last name) instead of "Private Individual". Still not a link, no hover card, and the real id is never sent (it contains the first name and birth year).
    2. **Tree views** (`GET /api/graph`: dashboard force graph, fan chart, pedigree) keep the person as an anonymous node labelled "Living <last name>" with their edges, so relatives reachable only through them stay connected. The node has no dates, places, photo or sex (`U`).
  - **Unchanged**: the people list, search, `GET /api/stats`, `GET /api/map/events` (no places or dates of living private people), `GET /api/people/:id` (still `404`), files linked to them (still hidden), and private stories.
  - **To decide in this section before implementing**: how a placeholder carries its display name without exposing the id. One option: per-response opaque ids (`N_private_1`, `N_private_2`, …, stable within one response so the same person is one node) plus a `privateNames: { [placeholder]: "Living Smith" }` map on each redacted response.
  - **Done when**: the above is specified and implemented, with API tests next to `tests/api/GuestMode.test.ts` (references, graph nodes and edges, every unchanged route) and an e2e check in `tests/e2e/guest-mode.test.ts` that a guest sees "Living <last name>" on a public relative's page and in the force graph.

---

### **6.15 New API Endpoints Required**

In addition to the endpoints in Section 6.10, the following new backend endpoints are needed:

| Method | Path | Purpose |
|:-------|:-----|:--------|
| `GET` | `/api/stories` | Paginated list of all stories (`StoryFeedItem[]`) |
| `GET` | `/api/stories/:id` | Full story — frontmatter + body Markdown |
| `POST` | `/api/stories` | Create new story (writes Markdown file). With a `create_key` it is safe to repeat (§5.5) |
| `PUT` | `/api/stories/:id` | Update story body + frontmatter |
| `DELETE` | `/api/stories/:id` | Delete story file. For an admin (or with auth off) it also deletes the story's asset files that no person, event or other story uses; for an editor they stay in the asset library as orphans |
| `DELETE` | `/api/stories/created/:key` | Delete the user's own story made with this `create_key`, if there is one (§5.5) |
| `PUT` | `/api/stories/:id/media` | Attach asset to story (multipart) |
| `DELETE` | `/api/stories/:id/media/:filename` | Remove the asset from the story (`404 ASSET_NOT_FOUND` if the story doesn't list it). `?permanent=true` (admin) also deletes the file, and its `assets.yaml` entry, unless a person, event or other story still uses it; the response then adds `fileDeleted: true \| false` to the story |
| `GET` | `/api/assets` | List all `/assets` files with referencing people/stories |
| `GET` | `/api/system/git-status` | Enhanced git status (see Section 7.2): `{ branch, dirty, pendingFiles[], hasPending, lastCommit }` |
| `POST` | `/api/system/commit` | Flush TransactionManager immediately with optional message override (see Section 7.2) |
| `GET` | `/api/system/git-log` | Paginated commit history `?limit&offset` → `{ commits[], totalCount }` (see Section 7.2) |
| `GET` | `/api/system/git-log/:hash` | Single commit detail with per-file before/after content (see Section 7.2) |
| `GET` | `/api/system/snapshots` | List all git tags / snapshots (see Section 7.2) |
| `DELETE` | `/api/system/snapshots/:name` | Delete a snapshot tag (see Section 7.2) |
| `POST` | `/api/system/restore` | Restore to commit or snapshot — full or single-person scope (see Section 7.2) |
| `POST` | `/api/system/branch` | Start a branch at HEAD and move HEAD onto it (the way out of detached HEAD after a full restore). Body `{ name }`. Admin. A missing or non-string `name` is `400 VALIDATION_ERROR`; a name that is not a valid branch name (the tag-name rules, applied to `refs/heads/<name>`, and not `HEAD` or starting with `-`) is `400 INVALID_NAME`; a name that clashes with an existing branch is `409 BRANCH_EXISTS`: the same name, the same name in another case (case-insensitive disks cannot hold both refs), or one name being a folder of the other (`main` and `main/x`), and HEAD does not move. Pending writes are committed first (under `withRepoLock`, so they land on the new branch), but `repoEpoch` is not bumped: the working tree does not change, so edits in flight still succeed. → `{ branch, hash }` (the new HEAD's full hash). |
| `GET` | `/api/people/:id/history` | Path-filtered commit log for a single person's YAML file (see Section 7.2) |

---

### **6.16 Technical Constraints (Mandatory)**

These constraints are non-negotiable for any data-dense genealogy UI:

1.  **Virtualization is Mandatory**: The Timeline Feed, Search Results, and People Browse table must use virtual scrolling (`@tanstack/react-virtual`). DOM nodes are only rendered for visible items. This is critical for datasets with thousands of events or search results.
2.  **Optimistic UI with TanStack Query**: Because the backend uses a debounced Git queue (Section 7.1), writes have slight latency. The React UI must use optimistic updates: update local React Query cache immediately on user action, send the `PUT`/`POST`, and only roll back if the API returns an error. Toast notifications (Sonner) confirm success or show rollback errors.
3.  **Hydration-Aware Shell**: The app shell must handle the 503 loading gate gracefully. On boot, connect to `GET /system/hydration/stream` (SSE) and display `HydrationProgress` overlay. Do not render data-dependent views until `hydrationState === "ready"`.
4.  **Typed API Client**: A shared `client/src/shared/api/` layer with typed fetch wrappers for every backend endpoint. Types shared or mirrored from the backend Zod schemas to ensure compile-time safety.
5.  **Responsive Design**: All pages must function on desktop (≥1280px), tablet (768px–1279px), and mobile (<768px) viewports: every control reachable on screen, no sideways overflow, touch rules met. The shell, page anatomy and touch rules are in 6.2.2; the Holy Grail panels in 6.5.1, the People table in 6.6, the charts in 6.7, the asset grid in 6.10 and the map in 6.11. Checked by `tests/e2e/responsive.test.ts` at all three widths.

### **6.17 API Additions Required for Frontend (Original)**

The following backend additions are needed to support the core frontend views. See Section 6.15 for the full extended list including Stories, Assets, and Git status endpoints.

- **`GET /api/people`**: Paginated list of all people (slim summaries). Query params: `?limit=50&offset=0&sort=last_modified&order=desc` (sorts: Section 5.1). Returns `{ people: SlimPersonSummary[], totalCount: number }`. Each summary: `{ id, names, sex, birthDate?, deathDate?, tags, assetCount, primaryAsset? }`. `primaryAsset` is the first entry from `assets[]`, used for photo display on the People Browse page.
- **`GET /api/stats`** (or extend `GET /system/status`): Dashboard stats — total people, total families (marriage event count), last modified timestamp.

---

## **7. Operational & Security Layer**

### **7.1 Git Operations**

- **Middleware**: "Auto-Commit". Every write operation (`PUT`, `POST`) results in a Git commit that captures the change.

**Debounced Commit Queue**:

The `TransactionManager` uses `isomorphic-git` (pure JavaScript, in-process) for all programmatic Git operations, avoiding child-process overhead:

- **Commit Window**: File writes are queued. After the last write in a burst, a **5-second debounce timer** starts (configurable with `COMMIT_DEBOUNCE_MS`, a non-negative integer of milliseconds; anything else fails at boot. The e2e backend sets it to 10 minutes so tests see pending writes deterministically). When the timer fires, all pending changes are committed in a single atomic Git commit via `isomorphic-git`.
- **Commit Message**: Semantic, operation-aware. `TransactionManager` accepts an optional `OperationHint` on each write that produces context-specific messages:
  ```typescript
  // src/core/writeContext.ts
  type OperationKind = 'create_person' | 'update_person' | 'delete_person' | 'upload_media' | 'delete_media'
                     | 'import_gedcom' | 'create_story' | 'update_story' | 'delete_story'
                     | 'link_asset' | 'unlink_asset' | 'unlink_asset_everywhere' | 'upload_assets' | 'update_asset' | 'delete_asset'
                     | 'upload_story_media' | 'remove_story_media' | 'generic';
  interface OperationHint { kind: OperationKind; subject: string; target?: string; detail?: string; count?: number; }
  // target: what the operation acts on (a person's or story's id), since two people can share a name
  ```
  - `create_person` → `"Add person: Johann Sebastian Bach (1685)"` (subject: display name + birth year when known)
  - `update_person` → `"Update person: Anna Bach — events, relationships"` (detail: the top-level fields whose content changed, of `names`, `sex`, `tags`, `relationships`, `events`, `assets`, then `private` when the flag changed (absent counts as `false`); no `— …` when none did)
  - `delete_person` → `"Delete person: Anna Bach"`
  - `upload_media` → `"Upload photo for: Johann Bach"`
  - `delete_media` → `"Remove photo from: Johann Bach"`
  - `import_gedcom` → `"Import 47 people from Bach-Family.ged"` (`"1 person"` for one; subject: the uploaded file's name, else `"GEDCOM file"`)
  - `create_story` / `update_story` / `delete_story` → `"Add/Update/Delete story: {title}"`
  - `link_asset` → `"Link file to: Anna Bach — letter.pdf"` (subject: the person's display name; detail: the file name)
  - `unlink_asset` → `"Unlink file from: Anna Bach — letter.pdf"`
  - `upload_assets` → `"Upload file: harbour.jpg"` for one file, `"Upload 3 files: harbour.jpg, …"` for several (subject: the first file's stored name; count: the files uploaded)
  - `update_asset` → `"Update file details: harbour.jpg — description, date"` (detail: the fields the request set, of `name`, `description`, `date`, `location`)
  - `delete_asset` → `"Delete file: harbour.jpg"`
  - `unlink_asset_everywhere` → `"Unlink file everywhere: harbour.jpg"` (the references a forced deletion stripped, when the file itself was not deleted)
  - `upload_story_media` → `"Add file to story: The Voyage"` (subject: the story's title, else its id)
  - `remove_story_media` → `"Remove file from story: The Voyage — map.jpg"` (detail: the file name)
  - `generic` → the subject itself.
  - Semantic messages are one line (whitespace runs in `subject` and `detail`, newlines included, become one space); messages longer than 72 characters are cut to 71 plus `…`.
  - **Where hints come from**: `writeFile`, `removeFile` and `trackFile` take an optional `hint` (after `author`). Without one, a write takes the hint the request in progress set with `setOperationHint(hint)` (stored in the write context, like the author), so every file one request writes (the person YAML, the uploaded file, `_meta/assets.yaml`) carries the same hint. Routes set: `POST /api/people` (create), `DELETE /api/people/:id` (delete), `PUT /api/people/:id/media` (upload), `DELETE /api/people/:id/media/:filename` (remove photo), `POST /api/stories` / `DELETE /api/stories/:id` (story create/delete), GEDCOM import (`setBatchHint`) and person restore, and the asset-library routes: `POST /api/people/:id/assets/link` (`link_asset`), `DELETE /api/people/:id/assets/link/:filename` (`unlink_asset`), `PUT /api/assets/:filename/meta` (`update_asset`), `DELETE /api/assets/:filename` (`delete_asset`, which also covers the people, stories and `assets.yaml` a `force=true` deletion rewrites: those writes carry `unlink_asset_everywhere` until the file is gone, then `setBatchHint` stamps the request's still-queued writes `delete_asset`, so if the deletion fails partway — a `409` because a person file became unreadable, or the unlink throwing — the rewrites commit as "Unlink file everywhere", never as a deletion that did not happen), `PUT /api/people/:id/events/:eventId/media` (`upload_media`, like person media), `POST /api/assets/upload` (`upload_assets`: each file is hinted on its own as it is stored, then `setBatchHint` derives one hint from the request's still-queued `assets/*` paths — subject the first of them, count how many — and stamps only those writes, so a commit that lands mid-upload names the files it holds and the final one names only the rest), and story media: `PUT /api/stories/:id/media` (`upload_story_media`) and `DELETE /api/stories/:id/media/:filename` (`remove_story_media`, also when `?permanent=true` deletes the file), with the story's title and `target: id`. Other person writes (`writePersonFile`) default to `update_person`, other story writes to `update_story`. Person and story hints carry the person's or story's id as `target`.
  - A commit gets the semantic message when every write in it carries a hint of the same kind, subject and target; repeated updates of one subject in a batch merge their details (`events` then `relationships, events` → `events, relationships`). Only field lists (`update_person`, `update_asset`) are split on commas; any other detail (a file name such as `Smith, John.pdf`) is kept whole and added once. A file created and then updated by the same author in one batch keeps its create hint (`"Add person: …"`, `"Add story: …"`). Otherwise (mixed operations, or any write without a hint) it falls back to: `"Update N files: Person X, ..."` (72-char truncated). Labels of paths staged as removals read `"Person X (deleted)"`, and a batch of removals only reads `"Delete N files: ..."`.
  - `flush(messageOverride?)` accepts an optional user-supplied message (wired to the "Commit Now" button in Settings). It replaces the message of every commit that flush makes (one per author); a blank override is ignored.
- **Commit Author** (Phase 5.9 item 7): each queued write records who made it. `writeFile`, `removeFile` and `trackFile` take an optional `author` (a username); when omitted, it is the signed-in user of the API request in progress (an `AsyncLocalStorage` request context, `src/core/writeContext.ts`, opened for every request before the auth guard), so helpers that write on a route's behalf need no extra parameter. Writes with no user (auth off, the file watcher's auto-ID, scripts) have no author.
  - A batch is split into one commit per author, in the order each author first wrote in the batch. A path queued by several authors in one batch is committed once, from its final state, attributed to the last writer. Each commit's message follows the rules above for its own writes.
  - Each batch is snapshotted when it is taken from the queue (under the write lock): every path is staged with its content at that moment, so a write made while the batch is being committed belongs to the next batch and its author.
  - A user's commit has author `<name> <email>`: `name` is the username without `<`, `>` or control characters (each run of control characters or whitespace becomes one space; `user` if nothing is left), and `email` is the user's optional `email` in `auth.yaml`, else `<name>@legacygraph.local` with characters other than letters, digits, `.`, `_` and `-` replaced by `-`. The committer is the server's identity (git config `user.name`/`user.email`, else `LegacyGraph <legacygraph@localhost>`). Commits with no author use the server's identity for both, as before.
  - Each author's commit stands alone (a batch is not atomic across authors). If one author's commit fails, its paths are reset in the index to HEAD so they cannot ride along in another commit, the other authors' commits still go ahead, and only the failed author's writes are re-queued, ahead of writes made since (so a newer write to the same path stays its last writer).
- **Flush on Demand**: The API exposes a mechanism to force an immediate flush (e.g., before a snapshot or on graceful shutdown), bypassing the debounce window.
- **Graceful Shutdown Flush**: Node process `SIGTERM`/`SIGINT` signals are trapped. The application blocks shutdown until `TransactionManager.destroy()` finishes flushing any buffered `isomorphic-git` commits, preventing data loss.
- **Mutex Retained**: The global Mutex still protects concurrent write access to the file system. The debounce only affects when `git commit` is invoked, not when files are written.
- **Extended Public API**:
  - `getPendingLabels(): string[]` — returns human-readable labels of all queued writes (exposed by `GET /api/system/git-status` to show the pending file list to the user): one per path (its latest label, `"<label> (deleted)"` when its latest write is a removal), each label once, in the order the paths were first queued.
  - `setBatchHint(hint: OperationHint | ((queuedPaths: string[]) => OperationHint | null)): void` — stamps the writes the current request queued (still pending) with a single bulk hint; given a function, the hint is derived from those writes' paths (each once, in queue order), and `null` leaves them as they are (used by GEDCOM import to collapse N individual file writes into one message: `"Import 47 people from Bach-Family.ged"`); outside a request, the writes queued outside any request. Other requests' writes (the same user's included) and writes queued afterwards keep their own hints (a batch hint never renames another commit's changes).
  - `deleteFile(relativePath, label, author?, hint?): Promise<void>` — deletes the file from disk (if present) and stages the removal in one step under the write lock (`removeFile` stages a file already deleted). Used by `DELETE /api/people/:id` and GEDCOM replace import.
  - `flush(messageOverride?: string): Promise<void>` — extended to accept an optional user-supplied commit message, overriding the auto-generated message for that single flush operation.
  - `withRepoLock<T>(fn): Promise<T>` — commits everything pending, then runs `fn` while no write can be queued and no commit can run (writes made meanwhile wait). It commits again if a write was queued while the first commit ran, and throws (`fn` not run) when pending writes cannot be committed. Used by full-repo restore. Before `fn` runs it bumps `repoEpoch`.
  - `repoEpoch: number` — each API request records it when it starts (in its write context). `writeFile`, `removeFile`, `deleteFile` and `trackFile` from a request whose recorded epoch is older throw `RepoChangedError` (nothing written): its data was read before a full restore replaced the working tree. Person create/edit/delete answer `409 REPO_RESTORED`; other routes refuse the write with their own error.
  - `identityFor(username | null): Promise<GitIdentity>` — the git identity a user's commits get (the server's for null); used as the snapshot tagger.

**isomorphic-git (Complete — Phase 3.6)**:

- **Status**: ✅ Complete. All programmatic Git operations (`add`, `commit`, `tag`, `log`) use `isomorphic-git`, a pure JavaScript Git implementation running entirely in the Node.js process. No child processes are spawned for Git operations.
- **Rationale**: The previous `simple-git` approach shelled out to the OS Git binary for every operation, incurring process-spawn overhead. `isomorphic-git` eliminates this entirely.
- **Scope**: The user's system Git remains available for manual CLI use and is unaffected.
- **Tradeoff**: `isomorphic-git` does not support every Git feature (e.g., advanced merge strategies). For operations like `push`/`pull` (future network sync), fall back to spawning system Git.

### **7.2 Git History & Recovery**

The git history is surfaced as a first-class, actionable feature. Users can browse the commit log, inspect what changed, and restore to any previous state — all from within the app.

**New API Endpoints** (all in `src/api/routes/system.ts` unless noted):

| Method | Path | Description |
|:-------|:-----|:------------|
| `GET` | `/api/system/git-status` | Enhanced: `{ branch, dirty, pendingFiles: string[], hasPending, lastCommit: { hash, fullHash, message, author, timestamp } \| null }` |
| `POST` | `/api/system/commit` | Flush `TransactionManager` immediately; optional `{ message? }` body (string, ≤ 1000 characters, else `400 VALIDATION_ERROR`) overrides auto-generated message → `{ committed: true, hash, timestamp }` (the new HEAD's full hash, committer time in ms), or `{ committed: false, hash: null, timestamp: null }` when nothing was committed. Editor. |
| `GET` | `/api/system/git-log` | Paginated commit history reachable from HEAD — `?limit=20&offset=0` → `{ commits[], totalCount, offset, limit }`. `limit` defaults to 20 and is capped at 100; a non-integer or negative `limit`/`offset` (or `limit=0`) is `400 VALIDATION_ERROR`. Each commit: `hash` (7 chars), `fullHash`, `message` (first line), `author` (name; the username for a signed-in user's commit), `email`, `timestamp` (author time, ms), `filesChanged: number \| null` (files changed against the first parent; all files for a root commit) |
| `GET` | `/api/system/git-log/:hash` | Single commit detail: `hash`, `fullHash`, `message` (first line), `fullMessage`, `author`, `email`, `timestamp`, `parents` (full hashes), and per-file `{ path, status: 'added'\|'modified'\|'deleted', isBinary, before: string\|null, after: string\|null }` (against the first parent, sorted by path) content via `git.readBlob`. Binary files (a NUL byte in the first 8000 bytes): `isBinary: true`, `before`/`after` null. Always `truncated` and `totalFiles`; commits with >50 changed files list the first 50 with `truncated: true`. `:hash` is 4–40 hex characters naming one commit; anything else (unknown, ambiguous, a ref name, not a commit) is `404 COMMIT_NOT_FOUND` |
| `GET` | `/api/system/snapshots` | List all git tags → `{ snapshots: [{ name, message, taggerName, timestamp, targetCommit: { hash, fullHash, message, timestamp } }] }`, sorted newest-first. Lightweight tags have `message` and `taggerName` null and the target commit's time as `timestamp`; tags that do not point at a commit are left out |
| `DELETE` | `/api/system/snapshots/:name` | Delete a snapshot tag → `204 No Content`. Admin. `404 SNAPSHOT_NOT_FOUND` if no tag has that exact name (names are matched against the tag list, never used as paths). |
| `POST` | `/api/system/restore` | Restore to a ref. Body: `{ ref: string, scope: 'full'\|'person', personId?: string, confirm: true }`. Admin. `confirm` must be `true` → `400 CONFIRM_REQUIRED` otherwise (checked first). `ref` is a commit hash (4–40 hex), a tag (snapshot) name, a branch name or `HEAD`; tags are peeled to their commit. A missing `ref`, another `scope`, or `scope: 'person'` without `personId` is `400 VALIDATION_ERROR`; an unknown ref is `404 REF_NOT_FOUND`. |
| `GET` | `/api/people/:id/history` | Path-filtered commit log for a single person's YAML file (the file the person was loaded from). Same pagination shape and `limit`/`offset` rules as `git-log`. `404 PERSON_NOT_FOUND` for a person not in the graph. Lives in `src/api/routes/people.ts`. |

**`GET /api/system/git-status` implementation notes**:
- `branch`: `git.currentBranch()` — returns `null` for detached HEAD (shown as `"HEAD"` in the UI).
- `dirty`: `git.statusMatrix()` — any file with a tuple other than `[1,1,1]` (tracked+unchanged) sets `dirty: true`. The server's own cache files (`_meta/.<name>`: `.graph-cache.json`, `.search-index.json`, `.geocode-cache.json`, `.batch-geocode-results.json`) are skipped, untracked or not, so a data folder made with a plain `git init` (no `.gitignore`) is not dirty forever and polls don't hash multi-MB caches. macOS `.DS_Store` files are skipped at any depth: Finder writes them into any folder it shows, and the app has nothing to commit for them.
- `pendingFiles`: `txManager.getPendingLabels()` — labels of writes not yet committed.
- `lastCommit.timestamp`: isomorphic-git uses Unix seconds (`commit.author.timestamp * 1000` for `Date`).
- Non-git repo: returns `{ branch: null, dirty: false, pendingFiles: [], hasPending: false, lastCommit: null }` — not an error.
- **503 gating**: `git-status` and `system/commit` are NOT 503-gated (always available, like `GET /system/status`).

**`POST /api/system/restore` — two scopes**:

- `scope: 'full'`: `git.checkout({ ref, force: true })` restores the entire working directory to the target state. Enters detached HEAD (the frontend shows a prominent warning and offers to create a new branch, `POST /api/system/branch`). Triggers full graph hydration rebuild via `graphEngine.hydrateInBackground({ forceFullRebuild: true })`. The `HydrationProgress` overlay re-appears automatically (server sets `hydrationState: 'loading'`). Pending writes are flushed first: the flush, the checkout and the start of the rebuild run under `TransactionManager.withRepoLock`, so they stay in history and no write lands between them. A request that started before the restore cannot write after it (`repoEpoch`, §7.1): an edit in flight gets `409 REPO_RESTORED` instead of overwriting a restored file. Tracked files absent from the target are removed; untracked and ignored files (`_meta/auth.yaml`, caches) are kept. Responds `{ scope: 'full', ref: <commit>, rebuildTriggered: true }` without waiting for the rebuild. Later writes commit on the detached HEAD (the branch keeps the history from before the restore).
- `scope: 'person'`: reads the person's YAML blob at the target commit via `git.readBlob` + a `resolveBlobAtCommit(dir, commitOid, filePath)` helper (walks commit tree to resolve blob OID), then writes the content back through the person write path (`writePersonFile`: validation, the per-file lock, graph, search index and watcher self-write). This creates a new **forward commit** — linear history preserved, no `git reset`. The partners' copies of marriages and divorces are changed with it (§5.5 Couple events). Only hot-patches the nodes written; no full rebuild needed. Commit message: `"Update person: {name} (restored from {shortHash})"`, authored by the admin; the commit is made at once (flush). `last_modified` is set to the restore time.
  - The file read is the person's current file (else `people/<id>.yaml`). A person deleted since the target commit is brought back (graph node added, as `POST /api/people` does).
  - Errors: `404 PERSON_NOT_FOUND` when the person is neither in the graph nor in that commit (or the id is not a single path segment); `404 PERSON_NOT_IN_REF` when the person exists now but not at that commit; `422 RESTORE_INVALID` when the file there is not a valid person with that id.
  - Responds `{ scope: 'person', personId, ref: <commit>, hash: <new HEAD>, rebuildTriggered: false, _version }` with `ETag` / `X-Previous-Version` (§5.5).

**History reads**: the full log from HEAD is read once per HEAD commit and cached (history is append-only while HEAD stays put), as is each file's history (`GET /api/people/:id/history`). Every isomorphic-git read passes an object cache kept per repository and HEAD, so a packed repository's pack index is parsed once rather than per object. A `:hash` (git-log detail) must name a commit object itself: an annotated tag object's hash is `404`; tag *names* given to restore are peeled. `src/core/GitHistory.ts` holds the read-only views.

**GEDCOM replace import**: the person files it deletes are deleted and staged as removals (`deleteFile`), so the import's single commit leaves a clean working tree. The import name in the message is the upload's file name without any directory (`/` or `\`).

**`GET /api/people/:id/history` algorithm**: Walk git log from HEAD (capped at 1000 commits). For each commit, compare the person's blob OID against the parent commit's blob OID via `resolveBlobAtCommit`. Include only commits where the OID changed. `O(n)` in commit count — acceptable at genealogy-dataset scales.

---

### **7.3 Authentication**

- **Local-First Auth**:
  - Credentials stored in `/_meta/auth.yaml` (BCrypt).
  - JWT Session (HttpOnly Cookie).
  - `npm run auth:add-user -- <username> [--role <role>]` adds a user or changes a password (`src/core/authUsers.ts`): passwords of at least 12 characters, bcrypt cost 12. It creates `auth.yaml` when missing, with a random 48-byte `jwt_secret` and `session_expiry: 24h`, writes it with mode `0600`, keeps an existing secret and `session_expiry`, and adds `_meta/auth.yaml` to the data directory's `.gitignore` (secrets never enter git history). The CLI never commits (it can run while the server does, and only the server commits): at startup, when `auth.yaml` exists, the server adds the line to `.gitignore` if it is missing (e.g. a folder restored from an older backup) and, when the `.gitignore` committed at HEAD does not ignore `auth.yaml` (`_meta/auth.yaml` or `/_meta/auth.yaml`), commits `.gitignore` through `TransactionManager` as the server, with the message `Ignore _meta/auth.yaml (logins)` (`src/core/authGitignore.ts`). The commit holds HEAD's `.gitignore` plus that one line (`TransactionManager.commitContent`), so uncommitted hand edits to `.gitignore` stay uncommitted; a `.gitignore` HEAD does not track is committed as it is on disk. A full restore (`POST /system/restore`, scope `full`) does the same right after checking out, since a commit from before the line was committed brings back a `.gitignore` without it. So backups carry the line. Ignoring a file does not untrack it: if `_meta/auth.yaml` is already in the git index, the server logs a warning at startup naming `git rm --cached _meta/auth.yaml` (it never removes the file from git itself), and `backup/backup.sh` warns too. Outside a git repository it only fixes the file; a failure is logged and does not stop the server (or the restore).
- **Roles** (Phase 5.9 item 4): every user in `auth.yaml` has `role: admin | editor | viewer`.
  - A user entry without `role` is an `admin`: before roles, every user could do everything, so existing installs keep working unchanged.
  - `npm run auth:add-user -- <username> [--role admin|editor|viewer]`: a new user gets the `--role` given, else `admin` if it is the first user in the file and `editor` otherwise. For an existing user the role changes only when `--role` is given. The CLI writes `role` explicitly.
  - The JWT carries the username and a session fingerprint (`sv`, see Session revocation), never the role. The role is looked up in the current `auth.yaml` (`AuthStore`) on every request, and a token for a user no longer in it gets `401 INVALID_TOKEN`.
  - **Enforcement** happens in one place: an `onRequest` hook registered after the auth guard (`registerRoleGuard`, `src/api/middleware/roles.ts`), keyed on the route the router matched (`request.routeOptions`), never the raw URL. The required role is the route's `config.role` (a role, or a function of the request for query-dependent routes), else `viewer` for `GET`/`HEAD` and `editor` for every other method. Public routes (login, logout, session, status, hydration stream) need no role. Too low a role gets `403 { error, code: "FORBIDDEN" }` and changes nothing. The one handler-level check is GEDCOM import, whose `mode` is inside the multipart body (`assertRole`).
  - When auth is off (no `auth.yaml`) there are no roles: every request is allowed, as before.
  - Required roles:

    | Role | Routes |
    |:-----|:-------|
    | `viewer` | Every `GET`/`HEAD` route (including `GET /api/export/gedcom`, §5.3), and `POST /api/places/resolve` (a lookup that writes nothing). |
    | `editor` | Every other write: people (`POST`, `PUT`, media upload/link/unlink, event media), stories (create, edit, delete, removing media without deleting the file), asset upload / metadata / linking, GEDCOM import in `additive` mode, batch geocoding (start, selections, results delete, apply), `POST /api/system/snapshot`, `POST /api/system/commit`. |
    | `admin` | `POST /api/import/gedcom` in `replace` mode (the default: it deletes every `people/*.yaml`), `POST /api/system/rebuild`, `DELETE /api/people/:id`, `DELETE /api/people/:id/media/:filename?permanent=true`, `DELETE /api/stories/:id/media/:filename?permanent=true`, `DELETE /api/assets/:filename` (it always deletes the file; `force=true` also unlinks it everywhere). Deleting asset files is admin-only everywhere: `DELETE /api/stories/:id` is an editor route, but only an admin's call also deletes the story's unused asset files (an editor's leaves them in the asset library for an admin to clean up). `POST /api/system/restore`, `POST /api/system/branch`, `DELETE /api/system/snapshots/:name` (Phase 5.8). |
  - **Client**: `GET /api/auth/session` returns `role` (`null` when signed out; `admin` when auth is off). Viewers don't see create, edit, upload, import or delete controls; editors don't see admin-only ones (GEDCOM replace import, Force Rebuild, permanent asset deletion). Any `403 FORBIDDEN` from `/api/*` shows a toast: "You don't have permission to do that." The action's own failure toast is skipped for a 403 (`toastFailure`, `client/src/shared/lib/errorToast.ts`), so a refusal shows one toast. The GEDCOM import mode is derived from the role, so a user who stops being an admin while Settings is open falls back to `additive`.
- **Session revocation** (Phase 5.9 item 9):
  - Each user has a `token_version` in `auth.yaml` (an integer, `0` when absent). A JWT carries a session fingerprint (`sv`): an HMAC-SHA256, keyed by `jwt_secret`, of the user's username, `token_version`, `password_hash` and role (base64url, 22 characters). A token whose fingerprint differs from the user's current one gets `401 INVALID_TOKEN`, as does a token without one (issued before this, so upgrading signs everyone out once) or for a user no longer in the file.
  - So changing a user's password or role ends every session they have, whether by the CLI or by hand-editing `auth.yaml`. The CLI also bumps `token_version` on every change, which also lets an admin end a user's sessions by hand without changing anything else. Removing a user ends their sessions because they are no longer in the file.
  - **Reloading `auth.yaml`**: the server holds the file in an `AuthStore` (`src/core/AuthStore.ts`). Changes made on disk (the CLI, a hand edit) are picked up without a restart: before using the config, the auth guard, login and session routes re-read the file and apply it when its contents changed (contents, not modification time, which coarse filesystem timestamps can leave unchanged), so a change applies to the next request. Concurrent requests share a read, but none is answered from a read that began before it arrived. A file that fails to parse or validate is logged and ignored (the last valid config stays in force). Whether auth is on is decided at boot: creating `auth.yaml` on a running server without one, or deleting it from a running server with one, takes effect only on restart (deleting it never turns auth off while running).
  - **Sign out** only clears this browser's cookie. When the server can't be reached the cookie stays, so the app says "Failed to sign out. You are still signed in." and does not look signed out. To end every session of a user, change their password (or, for an admin, their role).
- **User management** (Phase 5.9 item 8): admins manage logins in the app; every user can change their own password.

    | Method | Path | Role | Description |
    |:-------|:-----|:-----|:------------|
    | `GET` | `/api/users` | admin | `{ users: [{ username, role, email }] }` (`email` null when unset). Never password hashes or token versions. |
    | `POST` | `/api/users` | admin | Body `{ username, password, role, email? }` → `201 { username, role, email }`. `409 USER_EXISTS`. |
    | `PATCH` | `/api/users/:username` | admin | Body with any of `{ role, password, email }` (`email: null` clears it) → `200 { username, role, email }`. A new password or role ends the user's sessions; when admins change their own password or role, this session gets a fresh cookie and their other sessions end. `404 USER_NOT_FOUND`. |
    | `DELETE` | `/api/users/:username` | admin | `204`. Ends the user's sessions. `404 USER_NOT_FOUND`. |
    | `POST` | `/api/auth/password` | any signed-in user | Body `{ currentPassword, newPassword }` → `200`. A wrong current password is `400 WRONG_PASSWORD` (not 401, which means "signed out"). Ends the user's other sessions and sets a fresh cookie on this one (issued from the config this change wrote, so a later change still revokes it). |

  - Same rules as the CLI (`src/core/authUsers.ts`): passwords of at least 12 characters, bcrypt cost 12. Usernames are 1–64 characters of letters, digits, `.`, `_`, `@` and `-`. Emails must pass the same check `auth.yaml` is loaded with (so the server can always boot again, and git author lines stay well-formed). Invalid input is `400 VALIDATION_ERROR`.
  - The last admin can't be removed or demoted: `409 LAST_ADMIN`. (A user without `role` counts as an admin.) A file that has no admin (a hand edit) doesn't block other changes.
  - Changes are written through `AuthStore.update`: serialized, applied to the latest file on disk, written atomically with mode `0600` (never through git: `auth.yaml` is gitignored) and enforced at once. While `auth.yaml` on disk is invalid (a hand edit in progress), changes are refused with `409 AUTH_FILE_INVALID` rather than overwriting it. With auth off these endpoints return `409 AUTH_NOT_CONFIGURED`: turning login on stays a CLI step (`npm run auth:add-user`), followed by a restart.
  - `POST /api/auth/password`, and `PATCH /api/users/:username` requests that set a password, are rate-limited like login (10 attempts a minute). Role and email changes are not.
  - **Client**: Settings has an Account section for everyone signed in (change password) and, for admins, a Users section: the list of users with their roles, Add user, change role, reset password and remove (with confirmation). The current user's own row can't be removed, demoted or have its password reset from there (their own password changes under Account).
- **Client**: When `GET /api/auth/session` reports `authEnabled` without a `username`, the client renders a full-screen login page in place of the app, leaving the URL as is so the requested page opens after signing in. Any `401` from `/api/*` or `/assets/*` (other than a failed login) re-checks the session, so an expired session returns to the login page. Signing out removes all cached data and any unsaved notebook text from the client. The navigation (and Settings → Account) shows a Sign out button when signed in.
- **Content Safety (stored XSS)**: On a shared instance one editor's content is rendered for every other user, so nothing a user writes or uploads may run script on the app's origin.
  - **Markdown** (story bodies, `scrapbook_md`): rendered by Milkdown Crepe, which shows raw HTML (`<script>`, `<img onerror>`, …) as literal text and empties `javascript:`/`vbscript:`/`data:` link hrefs. Image sources pass through `safeImageSrc` (`client/src/shared/lib/safeUrl.ts`, Crepe's `proxyDomURL`): relative paths, `http(s):`, `blob:` and raster `data:image/*` are kept; any other scheme, including `javascript:` and `data:image/svg+xml`, becomes an empty source. Markdown assets in the lightbox render through `react-markdown` without raw HTML.
  - **Uploaded files** under `/assets/` are served from the app's origin, and SVG uploads are allowed, so every asset except a `.pdf` carries `Content-Security-Policy: sandbox; script-src 'none'; object-src 'none'`: opened directly, an SVG (or an HTML file dropped into the data folder) runs in an opaque origin with no script. PDFs are exempt because a sandbox breaks the browser's PDF viewer, whose scripting never runs on the page's origin.
  - Every response carries `X-Content-Type-Options: nosniff`.
  - `tests/e2e/stored-xss.test.ts` stores HTML, link and image payloads in a story and a scrapbook and asserts none runs, in view and edit mode.

### **7.4 Deployment (Self-Hosting)**

- **Single server**: With `CLIENT_DIST` set (the built `client/dist`), the backend serves the client itself on the same origin as the API. Build files under `/static/`, the app's fonts included (content-hashed; Vite `build.assetsDir: 'static'`, because `/assets/` is the data assets prefix) are served with `Cache-Control: public, max-age=31536000, immutable`; other files in `client/dist` (`index.html`, icons, basemap, map glyphs) with `no-cache`. Any other `GET`/`HEAD` outside `/api/`, `/assets/` and `/static/` returns `index.html` (`no-cache`) so client-side routes load directly; unknown `/api/*` routes stay JSON 404s. The server refuses to start if `CLIENT_DIST` has no `index.html`. The app shell is exempt from the 503 hydration gate and from rate limiting (only `/api/*` is limited).
- **Data folder**: `DATA_DIR` may be empty or missing. At startup (after the login check, so a server that refuses to start changes nothing) `createServer` calls `prepareDataDir` (`src/core/dataDir.ts`), which creates `people/`, `stories/`, `assets/` and `_meta/` (the people watcher and `/assets/` need their folders from the first boot) and, when `<DATA_DIR>/.git` is missing, starts a git repository on branch `main` with isomorphic-git, so the first edit is committed. Existing folders, files and repositories are left alone; only `<DATA_DIR>/.git` counts (a file there, as in a worktree or submodule, is a repository), so a data folder inside another repository gets its own, as `TransactionManager` only ever uses `<DATA_DIR>/.git`. A failure (such as a read-only folder) is logged and the server still starts; without a repository, commits fail and the git views report an empty history (§7.2). `ServerConfig.initRepo: false` skips the repository (tests of the non-git case).
- **Docker**: `Dockerfile` (multi-stage: client build, runtime dependencies, runtime on Node 26) runs `node --import tsx src/index.ts` in-process, so `SIGTERM` reaches the graceful shutdown that flushes pending git commits. Defaults: `HOST=0.0.0.0`, `PORT=3000`, `DATA_DIR=/data`, `CLIENT_DIST=/app/client/dist`, `GEONAMES_DB=/geonames/geonames.db`. `tsx` is a runtime dependency.
- **Container smoke test**: `scripts/docker-smoke.sh [image]` (without an argument it builds `legacy-graph:smoke` from the working tree first) runs the image against an empty data folder: adds a login with `auth:add-user`, waits for the health check, checks the API requires a login, the client is served and a font is served as `font/woff2` with the immutable cache header, signs in, creates a person, stops the container before the commit debounce runs out, and checks the edit was committed by that user to a new repository on `main` and that the log has no hydration, commit or missing-folder errors. CI runs it after building the image.
- **Compose**: `compose.yaml` bind-mounts the host data folder (`LG_DATA_DIR`) at `/data`, runs as the folder's owner (`LG_UID`/`LG_GID`), publishes the port on `127.0.0.1` only, and mounts the GeoNames folder read-only. An optional `cloudflared` service (profile `tunnel`) publishes it through an outbound-only Cloudflare Tunnel; it has a fixed address on the compose network, which is the only `TRUST_PROXY` entry. Cloudflare Access in front of the hostname is the recommended first gate, with the app's login behind it.
- **Backups**: `backup/backup.sh` (scheduled nightly by `backup/install.sh`, see **Backup schedule** below) pushes the data repository to a git remote (`LG_BACKUP_REMOTE`, default `backup`): every branch unforced (a branch that moved on at the remote fails the backup), every tag forced (snapshots can be deleted and re-created under the same name), and HEAD forced to the branch `latest`, which a restore clones (`git clone --branch latest`; after a full restore `main` can hold rolled-back data). On a detached HEAD with commits no branch holds (edits after a full restore), HEAD is also pushed unforced to `detached/<first 12 hex of the oldest such commit>`, so a second restore never overwrites the first one's edits; a remote `detached/*` whose commit a local branch contains is deleted. It warns (log and notification) on a detached HEAD with such commits, when `_meta/auth.yaml` is tracked in git (`git ls-files --error-unmatch`; pushed whatever `.gitignore` says, so the warning names `git rm --cached _meta/auth.yaml`), and otherwise when it is not git-ignored, and copies `_meta/auth.yaml`, which is not in git, to a local folder (`LG_BACKUP_LOCAL`), keeping 14 days. Its log line counts the data folder's uncommitted changes, leaving out macOS `.DS_Store` files. It fails loudly (log and notification) when the remote is missing or the push fails. `LG_BACKUP_NOTIFY=0` turns notifications off. Tested by `tests/backup/backupScript.test.ts` (CI installs zsh to run it).
- **Backup schedule** (`backup/install.sh`, zsh): installs or updates the nightly run of `backup/backup.sh` at 03:45 for the user who runs it, never as root (it refuses with a message when `id -u` is 0, for every action) and never inside the Docker container: the timer runs on the host, against the data folder the container mounts (`LG_DATA_DIR` in `.env` is that host path). The platform is `uname -s`. Settings: `LG_DATA_DIR`, `LG_BACKUP_REMOTE` and `LG_BACKUP_LOCAL` set in the installer's environment are written into the schedule (plist `EnvironmentVariables`, systemd `Environment=`, or assignments on the cron line); unset ones are left out, and `backup.sh` reads them from the repository's `.env` at run time. A setting containing a newline or another control character is refused with a message before anything changes (a newline would split it, and none can be written safely into a plist, a unit or a cron line). The log path is passed to `backup.sh` as `LG_BACKUP_LOG`, and its failure message names it (default without one: the platform's path below). Re-running the installer replaces the schedule rather than adding a second one.
  - **macOS**: a LaunchAgent `~/Library/LaunchAgents/com.legacygraph.backup.plist` (`StartCalendarInterval` 03:45; a run missed while asleep happens at wake), loaded with `launchctl bootstrap gui/<uid>`. Log: `~/Library/Logs/legacy-graph-backup.log`.
  - **Linux, systemd**: when `systemctl --user show-environment` succeeds, a user service and timer in `${XDG_CONFIG_HOME:-~/.config}/systemd/user/`: `legacy-graph-backup.service` (`Type=oneshot`, `ExecStart=<zsh> <repo>/backup/backup.sh`, where `<zsh>` is the absolute path `PATH` finds, not resolved through symlinks (a resolved Nix or Homebrew store path goes stale on upgrade); `Nice=10`, `IOSchedulingClass=idle`, output appended to the log with `StandardOutput=append:`/`StandardError=append:`) and `legacy-graph-backup.timer` (`OnCalendar=*-*-* 03:45:00`, `Persistent=true`, so a run missed while the machine was off happens at the next boot; `WantedBy=timers.target`; `StandardOutput=append:` needs systemd 240 or newer: Ubuntu 20.04+, Debian 10+), then `systemctl --user daemon-reload` and `systemctl --user enable --now legacy-graph-backup.timer`. User timers run only while the user has a session unless lingering is on; when `loginctl show-user` does not report `Linger=yes` the installer prints `loginctl enable-linger <user>`.
  - **Linux, cron** (no systemd user manager, e.g. a minimal server or WSL): one crontab line `45 3 * * * <settings> <zsh> <repo>/backup/backup.sh >> <log> 2>&1 # legacy-graph-backup`; install removes every line carrying that marker before adding it and keeps the rest of the crontab. The crontab is read with `crontab -l`; a failure counts as an empty crontab only when its error says `no crontab for`, and any other read error aborts with a message and changes nothing, so a read error never replaces the user's jobs. Uninstalling the only line removes the crontab with `crontab -r`. A systemd install also removes a marked line left by an earlier cron install, when `crontab` exists. The installer fails with a message only when there is neither a systemd user manager nor `crontab`.
  - Linux log: `${XDG_STATE_HOME:-~/.local/state}/legacy-graph/backup.log` (its folder is created by the installer).
  - `backup/install.sh run` runs one backup now through what is installed: `launchctl kickstart` on macOS, `systemctl --user start --no-block legacy-graph-backup.service` with systemd, and with cron the crontab line's command, in the foreground. With both a unit and a crontab line installed, systemd wins. It fails when nothing is installed. `backup/install.sh uninstall` removes the schedule (`launchctl bootout` and the plist; `systemctl --user disable --now` the timer, both unit files and a `daemon-reload`; the marked crontab line) and keeps the log and backups; with nothing installed it succeeds and changes nothing.
  - Tested by `tests/backup/installScript.test.ts` against a temporary `HOME`, with `uname`, `id`, `launchctl`, `systemctl`, `loginctl` and `crontab` stubbed on `PATH`.

---

## **8. Implementation Roadmap**

Implementation status, phase-by-phase progress, and the detailed task backlog are tracked in **`PROGRESS.md`**.

This spec defines _what_ to build. `PROGRESS.md` tracks _how far_ and _what's next_.

---

## **9. Comprehensive Test Strategy**

### **9.1 Unit Tests (Vitest)**

*   **GEDCOM**: Verify parsing of 5.5.1 and 7.0 specific tags. Verify export round-trip preserves `_gedcom` tags, divorces, privacy (`RESN privacy`), multi-line notes (`CONT`/`CONC`, indentation kept), parents of unknown sex, a third parent, `@` escaping, emoji at line splits, and that no line breaks a record open, exceeds 255 characters or points to a missing record; every re-imported person validates.
*   **GEDCOM export API** (`tests/api/GedcomExport.test.ts`): every role may export, guests and signed-out requests may not; private people are included and marked; headers (type, attachment filename, no-store); `503` while hydrating; a person deleted mid-export is skipped; export → `POST /api/import/gedcom` (replace) keeps the people, parents, spouses and `_gedcom` tags.
*   **Search**: Verify fuzzy matching for typos in names. Verify pagination (`limit`, `offset`) returns correct slices and `totalCounts`.
*   **Timeline**: Verify Gap Detection logic. Verify pagination returns correct slices with `totalCount`.
*   **Schemas**: Verify Zod schemas reject invalid data and accept new fields (`scrapbook_md`, `_gedcom`).
*   **Computed Cache (`_computed`)**: Verify `computeRelationships()` populates correct spouse, sibling, and children data. Verify invalidation recomputes only affected nodes and neighbors. Couples (`tests/core/Couples.test.ts`): one-sided marriages show on both people; status by divorce event, by `status`, by either partner's death, after remarrying, and with undated events; the graph's edges agree with `_computed`; a partner's death or removed marriage updates the other at once.
*   **Edge Reconciliation**: Verify diff-based patching adds/removes exact edges for parent and marriage changes without touching unrelated edges.
*   **Graph Cache**: Verify cache hit skips YAML parsing. Verify stale `mtime` triggers selective re-parse. Verify missing/corrupt cache triggers full Nuclear Hydration.
*   **TransactionManager**: Verify debounced batching collapses rapid writes into a single commit. Verify flush-on-demand bypasses the debounce window. Verify `isomorphic-git` operations run in-process (no child-process spawning). Verify `OperationHint` produces semantic commit messages for all `OperationKind` values. Verify `getPendingLabels()` returns human-readable labels. Verify `setBatchHint()` stamps all pending writes. Verify `flush(messageOverride)` uses the supplied message.
*   **SearchService Hot-Patch**: Verify incremental index update on node change. Verify index removal on node unlink.
*   **Worker Thread Hydration**: Verify worker function produces identical people/story output as inline BootLoader. Verify `hydrateInBackground()` completes and populates graph to same state as `hydrate()`. Verify `hydrationState` transitions correctly. Verify API returns 503 during loading for non-exempt endpoints.
*   **File Watcher (`@parcel/watcher`)**: Verify watcher detects add, change, unlink events for both `people/` and `stories/` directories. Verify subscription cleanup on shutdown. Verify story creation adds graph node with mentions edges. Verify story update refreshes metadata and edges. Verify story deletion removes node and edges from graph + search index.
*   **Slim Node Strategy**: Verify `scrapbook_md` and `_gedcom` are stripped from in-memory Graphology node `data` attribute after hydration. Verify graph cache serializes only slim data. Verify `GET /people/:id` returns full data (including `scrapbook_md` and `_gedcom`) by lazy-loading from disk. Verify search indexing still works without `scrapbook_md` in memory (bio field sourced during indexing, not from node attribute).
*   **Search Index Persistence**: Verify `SearchService.export()` serializes index to `/_meta/.search-index.json`. Verify `SearchService.import()` loads pre-compiled index and produces identical search results. Verify incremental boot only re-indexes nodes with changed `mtime`. Verify corrupt/missing index triggers full rebuild. Verify `spec_version` mismatch triggers full rebuild.
*   **Search Performance**: Verify `trackedPersonIds` and `trackedStoryIds` use `Set<string>` semantics (O(1) add/has). Verify FlexSearch limit bounds engine output correctly for paginated queries.
*   **Write-Event Deduplication**: Verify API-initiated writes register file path in the write-origin set. Verify file watcher skips hot-patch for self-written files (consumes entry from set). Verify external edits (not in write-origin set) are processed normally. Verify write-origin entries expire after TTL.

### **9.2 Integration Tests (Supertest)**

*   **Media Upload**: Test multipart upload -> FS write -> YAML update.
*   **Snapshots**: Trigger snapshot → verify git tag exists. Verify pending commits flushed before tagging. Verify `GET /system/snapshots` lists the tag. Verify `DELETE /system/snapshots/:name` removes the tag (204). Verify 404 for missing snapshot name.
*   **Git History API** (`tests/api/GitHistory.test.ts`): `GET /system/git-status` — branch, dirty, pending, lastCommit. `GET /system/git-log` — pagination, empty repo graceful. `GET /system/git-log/:hash` — file before/after, 404 for unknown hash. `POST /system/commit` — flushes pending, uses custom message, no-op when nothing pending. `POST /system/restore` — 400 without `confirm: true`, person-scope creates forward commit, person-scope 404 for unknown personId. `GET /api/people/:id/history` — correct commits returned, pagination, 404 for missing person. `POST /system/branch` (`tests/api/GitBranch.test.ts`) — admin-only, name validation, 409 for an existing branch, leaves detached HEAD with pending writes on the new branch, refuses clashing names by case or folder with HEAD unmoved, does not refuse an edit in flight, and `/system/status` reports `loading` (other routes 503) as soon as a full restore has answered.
*   **Graph Hydration**: Verify `BootLoader` correctly populates the `GraphEngine`.
*   **API `_computed` Contract**: Verify `GET /people/:id` returns pre-computed relationships without triggering on-the-fly traversal.
*   **System Status**: Verify `GET /system/status` returns accurate node/edge counts and hydration state.
*   **System Rebuild**: Verify `POST /system/rebuild` invalidates cache and triggers full re-hydration.
*   **Hydration SSE Stream**: Verify `GET /system/hydration/stream` sends `progress` events during loading and a `complete` event when finished. Verify immediate `complete` if already hydrated.
*   **Search Pagination**: Verify `GET /search?q=...&limit=10&offset=5` returns correct paginated slices with `totalCounts`.
*   **API Write Side Effects**: Verify `POST /people` indexes new person in search immediately. Verify `POST /people` with parents wires parent edges in graph and populates `_computed.children` on parent. Verify `PUT /people/:id` updates search index with new name. Verify `PUT /people/:id` with marriage event recomputes `_computed.currentSpouse` for neighbors. Couple events (§5.5; `tests/api/Couples.test.ts`, `tests/e2e/couples.test.ts`) are added, changed, moved to another partner and removed in both files, join copies that differed without losing text, files, dates or statuses, keep different marriages apart, are put back when a write fails (partway too), keep hand edits of the partner's file, and share one commit; impossible partners and parents are refused.
*   **Optimistic Concurrency** (`tests/api/Concurrency.test.ts`): `GET` person/story returns `_version` + `ETag`. `PUT` with a stale `If-Match` returns `409 CONFLICT` with `current` and `modified_by`, and writes nothing; matching or absent `If-Match` succeeds and returns the new version and `X-Previous-Version`. A watcher hot-patch of the server's own write does not change the version. Concurrent PUTs with the same `If-Match` yield exactly one success. Uploads and unlinks report versions.
*   **Authentication**: Verify login returns HttpOnly JWT cookie. Verify protected endpoints reject unauthenticated requests. Verify logout clears session.

### **9.3 E2E Tests (Playwright)**

*   **CUJ: Import Flow**: Upload GEDCOM -> Wait for Hydration -> Verify Node Count. ✅ Complete.
*   **CUJ: Holy Grail (Import → View → Edit → Persist)**: Upload GEDCOM → navigate to person → edit name → reload → assert persisted. ✅ Complete.
*   **CUJ: Search Navigation**: search button → type query → click result → assert navigation (`search-navigation.test.ts`; the `/` hotkey is covered by `command-palette.test.ts`, `/` and Cmd/Ctrl+K in and out of text fields by `app-shell.test.ts`). ✅ Complete.
*   **CUJ: App Shell**: `tests/e2e/app-shell.test.ts` (Section 6.2.2): at desktop, tablet and phone widths, the frame (`h-dvh`, `overflow: clip`, `viewport-fit=cover`), the labelled desktop rail and its remembered collapse, the tablet icon rail with tooltips, the phone drawer (labels, Dark mode switch, closing on Escape, the backdrop and navigation with focus back on the menu button, Search), the navigation swapping form as the window crosses a breakpoint, the status indicator and the Settings entry's branch, the top-bar search button, the palette hotkeys, the toast position, and Sign out from Settings → Account and from the drawer. ✅ Complete.
*   **CUJ: Page Anatomy**: `tests/e2e/page-anatomy.test.ts` (Section 6.2.2): every page's title is its only `h1`, in the top bar (the 404 page too, with the phone's menu button); the toolbar inline in the top bar from `md` up and, on phones, a row below it (the search field full width, then a `data-scroll-x` chip row) that still works; the primary action in the top bar, icon-only on phones; the story reader's and editor's back link, Edit Story / Save, and Delete / Discard as buttons from `md` up, and on phones Delete in the "⋯" menu and the editor's Save and Discard in its footer; the reader's 720 px column; the person page's back link, name as title and Add Event, and on phones "Write a story" in the "⋯" menu; the Graph's mode buttons staying put when the mode changes, and on phones Find person as the search field with results that can be picked; focus returning to what opened a dialog (Delete, Discard, a dialog a palette command opens) and staying on the new page after one that navigates, even when it navigates after a slow request. ✅ Complete.
*   **CUJ: Person Page Layout**: `tests/e2e/person-layout.test.ts` (Section 6.5.1): on desktop, each column collapsing to its strip and expanding to its old size with focus following, the last open column staying open, collapse by dragging, the strip's width when the window is resized, and sizes and collapsed columns kept between people but not after a reload; on tablets, the Context drawer (focus back on its button, its tab remembered, the lightbox usable inside it, Escape closing the lightbox first) and the avatar's upload with the drawer closed; on phones, the tabs, their sideways scrolling, a relative opening on their Profile from the top, and the open pane kept when the phone is turned; an open photo and the text being typed about it kept through a turn, and a dialog staying on top; a collapsed column's scroll position, and no column collapsing because another expands; notebook text surviving a collapse, a closed drawer and a turn, cancelled text staying gone, the notebook changing with the person, an edit left open (or still saving) never reaching the next one, the notes following changes made elsewhere, and slow saves (typing after Save, coming back, a late failure, a save queued behind another, the failed text giving way to a later save, to Cancel and to signing out); and on a 768 px tablet, no top bar control covering another. ✅ Complete.
*   **CUJ: Page Widths**: `tests/e2e/page-width.test.ts` (Section 6.2.2), with faked API responses and scrollbars that take space: every page's content at its `maxWidth`, centered, from 390 to 2560 px, with the scrollbar at the window's edge; the People pager and headings in line with the rows. ✅ Complete.
*   **CUJ: Touch Targets**: `tests/e2e/touch-targets.test.ts` (Section 6.2.2), with faked API responses, on a touch screen at 390×844, 844×390, 820×1180 and 1440×900: a sweep over every page, dialog, drawer, menu, open list, inline editor and the lightbox that measures where a tap reaches each control (at least 44 × 44 px, not covered or cut off). ✅ Complete.
*   **CUJ: Touch**: `tests/e2e/touch.test.ts` (Sections 6.2.2 and 6.3.2), with faked API responses: what a mouse reveals by hovering, and the photo and story cards' buttons or "⋯" menu, with a mouse, on a laptop with a touch screen, on a tablet with a mouse and on a phone; the keyboard revealing it too; each card's menu by role, covering no photo, badge or name, its taps not reaching the card, and focus going back to it, and a tap outside it only closing it; pencils and chevrons by role; the navigation rail on a phone turned sideways; a date that can't be read saying so, and Save going to it; a tap on a photo, a person chip and an @mention doing one thing, without a hover card; icons staying beside their labels in the taller buttons; and the map's scope buttons saying why they do nothing. `client/src/shared/lib/hoverOnly.test.ts` keeps new hover-only classes out. ✅ Complete.
*   **CUJ: Settings by width**: `tests/e2e/settings-layout.test.ts`: file names, commit messages, authors and snapshot names without a break don't make the page wider than the screen. ✅ Complete.
*   **CUJ: People and Assets Lists**: `tests/e2e/lists.test.ts` (Sections 6.6 and 6.10), with faked API responses so the content is the same on every run: on phones, a card per person (long names, missing dates) and a chip for every sort; on tablets, no Tags or Assets columns; on desktop, every heading sorting; the headings, loading rows and rows sharing their columns and Name keeping its width, at the narrowest and widest of each; the order kept across widths; page turns and sorts starting from the top; the search, empty and failed states (a loaded list stays when a later refresh fails); the gallery's column count on both sides of each breakpoint and with the navigation collapsed, its cards holding unbroken names; both lists resized while scrolled down, with no gaps or overlaps, the same item staying on top and no drift; opening a person by keyboard, by a click on the row and in a new tab, with the focus kept when the layout changes; and, outside the lists, search results showing dates as written and person pickers showing only the year. The server's side of sorting is in `tests/api/PeopleSort.test.ts`. ✅ Complete.
*   **CUJ: Dialogs and Editors by width**: `tests/e2e/dialogs.test.ts` (Sections 6.2.2, 6.4, 6.9.3 and 6.10), with faked API responses: every dialog, with long content, at phone widths (tall, and as short as with a keyboard), on both sides of 768, on a phone turned sideways and on desktop: a bottom sheet (full height, or as tall as a confirmation's text) or centered, its title and every footer button in view and not covered, nothing too wide, and the same elements all along; typed text and scrolling kept when the phone is turned; validation errors and toasts leaving the footer in view; a confirmation over a sheet closing alone (Escape, a tap outside) and focus going back, also after a dialog the palette opened; sheets, palette and story footer above a (simulated) keyboard, and pinch zoom moving nothing; the palette at the top on phones; the lightbox stacked or side by side, for editors and viewers; the story editor's footer (saving, a failed save, a new story, readers), a story opened or reloaded in edit mode having its text, and the text, cursor and scrolling kept through a turn; the `@mention` list and formatting toolbar on screen and working by touch; and every field on every page at least 16 px on phones. ✅ Complete.
*   **CUJ: Writes while offline**: `tests/e2e/offline.test.ts` (Section 5.5), against the real server with the browser offline: a story's Save, Discard, deletion and photos, a new story, the notebook, the event editor and its files, relationships, creating a person, a gallery upload, a snapshot, accounts, signing in and out: each says that it failed, keeps what was typed and works again once online. ✅ Complete.
*   **CUJ: Creating a story once**: `tests/e2e/story-create.test.ts` (Section 5.5), against the real server with the answer to the creation lost: one story after auto-save, Create or a photo tries again, also with other text; none after Discard or leaving; someone else's change since is a conflict. ✅ Complete.
*   **CUJ: Keeping one's place**: `tests/e2e/view-continuity.test.ts` (Sections 6.2.2, 6.5.3, 6.7 and 6.11), with faked API responses: tapping people in the force graph with a trembling finger, beside the dot, and where the browser alters canvas reads; the back link to the graph and the map as they were left (also after a reload), through relatives and from a story; View on graph and View on map, by role and width, with Undo. ✅ Complete.
*   **CUJ: Graph and Map by width and touch**: `tests/e2e/graph-map.test.ts` (Sections 6.7 and 6.11), with faked API responses and real touch points (sent through the DevTools protocol): on phones, the pickers' own row with lists that aren't clipped, the mode icons and the map's chips; the legends' default and remembered state; compact mode on both sides of 640 px; panning, pinching and tapping in all three charts, also when they start on a person; the wheel zooming around the pointer; an open preview moving along with a drag, a pinch and the wheel in all three charts, closing on a click or tap outside it and not on one on its text; the view, focal person and open preview kept through a turn and across the breakpoints; the focal person picker and Find person opening again right after a pick; the pedigree's expand buttons, covered by no card and working in both layouts; the force graph's hover card for a mouse and never for a finger, and fingers and a pen moving the graph where a mouse moves the person, on devices with several of them; an empty tree; and the map's drawer (height, safe area, swipe, on top of the events) and time slider. ✅ Complete.
*   **CUJ: Responsive Layout**: `tests/e2e/responsive.test.ts`, in the `desktop` (1920×1080), `tablet` (820×1180) and `mobile` (390×844, touch) Playwright projects: on every route (with content only the test seeds), no interactive element outside the viewport, focusing each control scrolls nothing sideways and overflows no clipping container, and the primary action is on screen and clickable; plus the login page and the hydration overlay. ✅ Complete.

### **9.4 New Unit Tests Required (Phases 3.11–3.15)**

*   **ID Generator**: `generatePersonId()` correctness for name slugification, missing fields, diacritics, uniqueness, file-name collision fallback.
*   **Auto-ID Watcher**: Dropping YAML without `id` triggers generation, YAML rewrite, and file rename.
*   **GeocodingService**: Known city returns lat/lng; cache hit skips HTTP; rate limiter fires; fallback on failure; historical name preservation.
*   **Place Schema**: String location coerces to `{ name }` on parse; full Place object round-trips; invalid Place rejected.
*   **DateParser Audit**: All fuzzy modifier cases (`BET`, `BEF`, `AFT`, `ABT`, `EST`, `CAL`, year-only, month-year).
*   **Asset Deletion API**: `DELETE /people/:id/media/:filename` — 204, file gone, YAML updated; 404 for missing person; 404 for filename not in assets.
*   **Timeline Slicer (undated)**: Undated events appear before dated events; `unknown_date_header` item present; dated events retain correct order.

