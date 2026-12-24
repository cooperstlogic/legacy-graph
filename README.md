<div align="center">

# LegacyGraph

**A self-hosted genealogy platform where the database is your file system.**

Plain YAML and Markdown on disk, versioned by Git, served by an in-memory graph runtime.

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.12-brightgreen)](https://nodejs.org)
[![Tests](https://img.shields.io/badge/tests-675%20unit%20%2B%2033%20e2e-success)](#testing)

</div>

![Force-directed family graph](docs/screenshots/dashboard-force-graph.png)

---

## Design principles

Four ideas shape the whole system:

1. **The Notepad Rule** — the database *is* the file system. Every person is a YAML file, every
   story a Markdown file, and the whole tree is legible in a text editor. The app is an enhancer,
   not a gatekeeper.

2. **Git is the undo button** — every save is debounced into an atomic commit in your data
   directory. Your history has a history.

3. **Event-sourced truth** — only `relationships.parents[]` is ever stored. Spouses, children, and
   siblings are computed at runtime by replaying life events, so the data can never contradict
   itself.

4. **Local-first** — no cloud dependency, no account, no telemetry. Geocoding runs against a local
   GeoNames SQLite database and the map ships its own offline basemap, so none of your data ever
   leaves the machine. Fonts are bundled too, so the app also works fully airgapped. (An image
   that a story or note links to by URL is still fetched from where it lives.)

### The file format

GEDCOM is the genealogy interchange standard, and LegacyGraph imports it — but it dates to 1984
and was built for machine exchange between institutions, not for reading. Records are numbered tag
lines, identity is a pointer (`@I1@`), and a marriage isn't a fact about a person at all: it lives
in a separate `FAM` record that both spouses point into, so telling who married whom means
resolving cross-references.

```gedcom
0 @I1@ INDI
1 NAME Johann /Bach/
2 GIVN Johann
2 SURN Bach
1 SEX M
1 BIRT
2 DATE 21 MAR 1685
2 PLAC Eisenach, Germany
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 MARR
2 DATE 3 DEC 1721
2 PLAC Köthen, Germany
```

The same person as LegacyGraph stores him — one file, named for its own ID, readable without a
tag reference table:

```yaml
# people/N_johann-bach-1685-eisenach-7x9az2kp.yaml
version: '5.1'
id: N_johann-bach-1685-eisenach-7x9az2kp
names:
  - primary: true
    first: Johann
    last: Bach
sex: M
relationships:
  parents:                       # the ONLY stored relationship
    - id: N_johann-ambrosius-bach-1645-erfurt-k2mq8vtt
      type: biological
events:
  - type: birth
    date: 21 MAR 1685            # kept exactly as you wrote it
    sort_date: '1685-03-21'      # machine-sortable twin
    location:
      name: Eisenach
      lat: 50.9807
      lng: 10.31522
      countryCode: DE
      admin1Name: Thuringia
  - type: marriage               # a fact about this person, not a side record
    date: 3 DEC 1721
    sort_date: '1721-12-03'
    partner_id: N_anna-magdalena-wilcke-1701-zeitz-ld4vxn02
    status: married
    location:
      name: Köthen                # coordinates are optional — a bare name is valid
      countryCode: DE
```

What that buys you:

- **Readable without the app.** Field names are words, not tags; one person is one file, named for
  the person. `cat` is a viewer, and a stranger can follow the record without a manual.
- **Diffable.** Because each person is a separate file and the format is line-oriented, a Git diff
  shows exactly which fact changed. Genealogy is decades of small corrections; this makes each one
  legible.
- **Portable.** Plain UTF-8 YAML and Markdown in ordinary directories. Any language with a YAML
  parser can read the whole tree, and the schema is specified field by field in
  [`SPECIFICATION.md`](SPECIFICATION.md) §3. Copy the directory and you have moved your data —
  there is no export step, because there is nothing to export *from*.
- **Lossless on import.** GEDCOM tags that don't map onto the schema are preserved verbatim under
  `_gedcom` on the person rather than dropped, so importing doesn't quietly discard the parts
  LegacyGraph doesn't model, and export writes them back out (see
  [Import and export GEDCOM](#import-and-export-gedcom)).

Dates are stored twice on purpose: `date` keeps the original, fuzzy, human string (`"Bet. 1900 and
1910"`, `"21 MAR 1685"`) and `sort_date` holds a strict ISO-8601 value for ordering. Research is
often uncertain, and the format shouldn't force you to invent precision you don't have.

---

## Screenshots

> All screenshots use a generated demo dataset with 260 synthetic people across six generations,
> 1816–2019. 

### Person detail — the "Holy Grail" layout

Computed relationships on the left, an event timeline with gap indicators in the centre, and
assets / notebook / GEDCOM tabs on the right.

![Person detail page](docs/screenshots/person-detail.png)

### Three ways to read a tree

<table>
<tr>
<td width="50%"><img src="docs/screenshots/fan-chart.png" alt="Fan chart"></td>
<td width="50%"><img src="docs/screenshots/pedigree.png" alt="Pedigree chart"></td>
</tr>
<tr>
<td><b>Fan chart</b> — 360° Ahnentafel with paternal/maternal lineage colouring, 3–6 generations deep.</td>
<td><b>Pedigree</b> — bidirectional Reingold–Tilford layout with progressive disclosure; descendants left, ancestors right.</td>
</tr>
</table>

The force graph on the hero image is the third mode: a Y-gravity layout that pins each person to
their birth decade, with sex-coloured nodes and marriage/parent edges.

### Map view

Every geocoded event on an offline basemap. Zooming crossfades between a heatmap, embers, and
individual pins; the dual-handle time slider scrubs and plays back the window, all filtered on the
GPU.

![Map view](docs/screenshots/map.png)

### Stories

Markdown files with YAML frontmatter. `@N_xxx` mentions become real graph edges, rendered as
person chips and surfaced on the profiles they reference.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/stories.png" alt="Stories feed"></td>
<td width="50%"><img src="docs/screenshots/story-detail.png" alt="Story reader"></td>
</tr>
</table>

### Browse, search, and assets

<table>
<tr>
<td width="50%"><img src="docs/screenshots/people-list.png" alt="People browse"></td>
<td width="50%"><img src="docs/screenshots/command-palette.png" alt="Command palette"></td>
</tr>
<tr>
<td><b>People</b> — virtualized, sortable, paginated.</td>
<td><b>Cmd+K</b> — server-side FlexSearch across people, stories, and places.</td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/assets.png" alt="Asset gallery"></td>
<td width="50%"><img src="docs/screenshots/settings-light.png" alt="Settings in light mode"></td>
</tr>
<tr>
<td><b>Assets</b> — every file in one grid, with orphan detection and backlinks to people and stories.</td>
<td><b>Settings</b> — system status, GEDCOM import, batch geocoding. Light and dark themes throughout.</td>
</tr>
</table>

---

## Getting started

### Requirements

- Node.js ≥ 22.12
- Git

### Install

```bash
git clone https://github.com/cooperstlogic/legacy-graph.git
cd legacy-graph
npm install
cd client && npm install && cd ..
```

### Configure

Create a `.env` file in the repository root:

```bash
DATA_DIR=./data       # where your family history lives
PORT=3000
```

`DATA_DIR` is required — the server refuses to boot without it. It can be an empty (or missing)
folder: on first start the server creates `people/`, `stories/`, `assets/` and `_meta/`, and
starts a git repository on `main` if the folder has none, since every edit is committed there.

Point `DATA_DIR` at an existing tree instead to load it as-is; an existing repository is left alone.
The repository must be the data folder itself: a data folder inside another repository gets its
own, which the outer one then sees as an embedded repository and does not back up.

### Generate a demo dataset

To see the app populated before importing anything real:

```bash
npm run generate:synthetic-data -- --count 260 --generations 6 --stories 12 --output ./data
```

### Run

```bash
npm start                    # backend on :3000
cd client && npm run dev     # frontend on :5173, proxies /api → :3000
```

Open http://localhost:5173. The graph hydrates in a worker thread while the server stays
responsive; a progress overlay streams the boot over SSE, and the API returns `503` until the
graph is ready.

For a production build served by the backend itself (one port, no Vite), build the client and
point `CLIENT_DIST` at it:

```bash
cd client && npm run build && cd ..
CLIENT_DIST=./client/dist npm start    # app and API on :3000
```

To keep it running on a home server, see [Self-hosting with Docker](#self-hosting-with-docker).

### Import and export GEDCOM

Settings → **Data** → *Import GEDCOM*. Unmapped GEDCOM tags are preserved verbatim under
`_gedcom` on each person, so nothing is silently dropped on the way in.

Settings → **Data** → *Download GEDCOM* (or **Export GEDCOM** in the command palette) saves the
whole tree as a GEDCOM 5.5.1 file, `legacy-graph-YYYY-MM-DD.ged`, through
`GET /api/export/gedcom`. Any signed-in user can export; guests can't. People, events, places,
parents, marriages, divorces, scrapbook notes and the preserved `_gedcom` tags are included.
Private people are included too, marked `RESN privacy`, so check before you share the file.
Stories and media files are not: GEDCOM is for moving a tree to other genealogy software, and
the data folder is the full backup. `SPECIFICATION.md` §5.3 lists exactly what is exported.

---

## Optional: offline geocoding and maps

Place search, EXIF reverse-geocoding, and the map view all read from a local GeoNames database.
Without it the app runs fine — geocoding simply returns empty and locations stay as plain strings.

```bash
npm run geonames:build       # downloads ~580 MB, builds ~900 MB at ~/.legacy-graph/geonames.db
```

Override the location with `GEONAMES_DB=/path/to/geonames.db` in `.env`.

Once built, Settings → **Data** → *Scan Locations* batch-geocodes every location string in your
tree, scores each match by confidence, and lets you review and correct before applying. Original
strings are preserved under `_gedcom.original_locations`.

---

## Authentication

Login is off until you add a user, which is fine for a single user on `localhost`. The server
only listens on `localhost` by default (`HOST`), and **refuses to start on any other address
without a login**, unless you set `ALLOW_UNAUTHENTICATED=true` because something else (such as
Cloudflare Access) already restricts who can reach it.

Add a user, or change a password, with:

```bash
npm run auth:add-user -- dylan                  # prompts for the password (12+ characters)
npm run auth:add-user -- grandma --role viewer  # roles: admin, editor, viewer
```

Each user has a role. **Viewers** can only read, **editors** can create and edit people,
stories and assets, and **admins** can also do what can't be undone in the app: GEDCOM import
in replace mode, Force Rebuild, deleting people, and deleting asset files. The first user is an
admin and later ones are editors unless you pass `--role`; users in an `auth.yaml` written
before roles existed are admins.

Once you're signed in as an admin, **Settings → Users** lists everyone and lets you add users,
change roles, reset passwords and remove users, without a restart. Everyone can change their own
password under **Settings → Account**. Each person's edits are committed to git under their own
name (set an optional `email` per user in `auth.yaml`, or in the Add user dialog).

This creates `$DATA_DIR/_meta/auth.yaml` with a random session secret and a bcrypt hash, readable
by you only, and adds it to the data folder's `.gitignore` so secrets never reach git history. The
server commits that `.gitignore` line the next time it starts, so backups keep it.
The first user turns login on, which takes effect when you restart the server. After that, a
running server picks up new users and changes on its next request, and changing someone's password
or role signs them out everywhere.

With a login, the app shows a sign-in page, and every API endpoint and `/assets/` file requires a
session, except `POST /api/auth/login`, `GET /api/auth/session`, `GET /api/system/status`, and the
hydration SSE stream. The app shell itself (HTML, JS, CSS) is public: it holds no family data.
Sessions are JWTs in an HttpOnly, `SameSite=Strict` cookie, marked `Secure` when the request
arrived over HTTPS (behind a proxy, that needs `TRUST_PROXY`).

Cross-origin API requests are refused unless you list the origins: `CORS_ORIGINS=https://a.example`.

### Rate limits and reverse proxies

Every API endpoint is limited to 600 requests per minute per signed-in user (or per client IP when
signed out); login is limited to 10 attempts per minute per IP. Tune the general limit with
`RATE_LIMIT_MAX` in `.env`.

Behind a reverse proxy, set `TRUST_PROXY` to the proxy's address or CIDR so limits apply to real
clients instead of all traffic sharing the proxy's IP:

```bash
TRUST_PROXY=10.0.0.5                  # or 172.16.0.0/12, or several: 10.0.0.5,10.0.0.6
```

Avoid `TRUST_PROXY=true`. It trusts `X-Forwarded-For` from every client, so anyone can spoof
their IP and dodge the login limit (the server warns at boot). Hop counts such as `TRUST_PROXY=1`
are rejected at startup: Fastify can't verify the peer from a count, so it would trust nothing.

---

## Self-hosting with Docker

`compose.yaml` runs LegacyGraph as one container (API plus the built client) on a home server
such as a Mac mini with [OrbStack](https://orbstack.dev) or Docker Desktop, or a small Linux VPS.
The data folder stays a normal folder on the host, so you can still read, edit, and back it up
directly; edits you make there show up in the app live.

1. **Configure.** Copy `.env.example` to `.env` and set `LG_DATA_DIR` (your data folder: an
   existing tree, or an empty folder the server sets up and starts a git repository in), and
   `LG_UID`/`LG_GID` (`id -u`, `id -g`) so files the app writes stay yours.
2. **Build and add a login.** The container listens beyond `localhost`, so it requires one:

   ```bash
   docker compose build
   docker compose run --rm legacy-graph npm run auth:add-user -- dylan
   ```

3. **Start.** `docker compose up -d`, then open http://localhost:3000 (`LG_PORT` to change it).
   The port is bound to `127.0.0.1` only. GeoNames is read from `~/.legacy-graph` if you built it
   (`LG_GEONAMES_DIR` to change it).

### Remote access: Cloudflare Tunnel and Access

Nothing needs to listen on the internet. A [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
makes an outbound connection and publishes the app on your hostname:

1. In Cloudflare Zero Trust, create a tunnel and add a public hostname that points to
   `http://legacy-graph:3000`.
2. Put `TUNNEL_TOKEN=...` and `COMPOSE_PROFILES=tunnel` in `.env`, then `docker compose up -d`.
3. **Add a Cloudflare Access application for the same hostname** with a policy listing the
   people allowed in (by email). A family tree holds details about living people: Access keeps
   everyone else from even reaching the login page, and LegacyGraph's own login stays as the
   second layer.

`TRUST_PROXY` is preset to the `cloudflared` container's fixed address, so rate limits see real
client IPs and session cookies are marked `Secure`.

### Backups

The data folder is a git repository and the app commits every edit, so a backup is a `git push`
to a private remote. `backup/backup.sh` pushes nightly and keeps local copies of
`_meta/auth.yaml` (not in git):

```bash
git -C "$LG_DATA_DIR" remote add backup git@github.com:you/family-tree-backup.git
backup/install.sh            # schedule it nightly at 03:45 (safe to re-run)
backup/install.sh run        # run one backup now, to test
backup/install.sh uninstall  # remove the schedule (keeps the log and backups)
```

`backup/install.sh` sets up the schedule for the user who runs it:

- **macOS**: a LaunchAgent (a run missed while the Mac sleeps happens at wake).
  Log: `~/Library/Logs/legacy-graph-backup.log`.
- **Linux**: a systemd user timer, `legacy-graph-backup.timer` (a run missed while the machine was
  off happens at the next boot), or, where there is no systemd user manager, a crontab line.
  Log: `~/.local/state/legacy-graph/backup.log` (`$XDG_STATE_HOME` if set). It needs `zsh` and
  `git` (`sudo apt install zsh git`). Check it with `systemctl --user list-timers` or
  `crontab -l`. A user timer runs only while you are logged in unless lingering is on; on a
  server, turn it on once (the installer reminds you): `loginctl enable-linger $USER`. The timer
  needs systemd 240 or newer (Ubuntu 20.04+, Debian 10+).

Run the installer as yourself, not with `sudo`: it refuses to run as root.

**With Docker**, run the installer on the Docker host, not inside the container: the timer runs
`backup/backup.sh` on the host against the data folder the container mounts, so `LG_DATA_DIR` in
`.env` (the host path) is the folder it backs up. The host needs `zsh` and `git`, and the git
remote's credentials (an SSH key for that user).

Settings: `LG_DATA_DIR`, `LG_BACKUP_REMOTE` (default `backup`) and `LG_BACKUP_LOCAL` (default
`~/Backups/legacy-graph`). The script reads them from `.env` each night; any you set in the
environment when you run `backup/install.sh` are written into the schedule instead. Files you change by
hand outside the app are not committed by it; the log counts them.

What is pushed: every branch (never forced, so a branch that has moved on at the remote fails the
backup instead of being overwritten), every snapshot, and **`latest`**, which always holds what
the app showed at the last backup. After a full restore the data folder is on a detached HEAD;
until you create a branch in Settings → Git Status, the edits you make are also kept on
`detached/<id>` (one per restore, removed once a branch holds them), and each backup warns. The
backup also warns if `_meta/auth.yaml` is not in the data folder's `.gitignore`.

**Restoring from a backup.** Clone `latest`, not the default branch: after a restore in the app,
`main` can still hold the data you rolled back.

```bash
docker compose down
git clone --branch latest git@github.com:you/family-tree-backup.git /path/to/family-data
git -C /path/to/family-data remote rename origin backup
mkdir -p /path/to/family-data/_meta
cp ~/Backups/legacy-graph/auth/auth-YYYY-MM-DD.yaml /path/to/family-data/_meta/auth.yaml
```

Point `LG_DATA_DIR` at the new folder and `docker compose up -d`; caches rebuild on first start.
On startup the server makes sure `.gitignore` ignores `_meta/auth.yaml` and commits it if needed
(a backup made before this was fixed lacks the line).
The app then keeps working on the branch `latest`.
Without a copy of `auth.yaml`, add a login again with `auth:add-user`.

### Updating

```bash
git pull && docker compose build && docker compose up -d
```

Stopping the container (`docker compose stop`) flushes any pending git commit first.

---

## Architecture

LegacyGraph runs a **dual-head** pattern: one head owns durability, the other owns speed.

```
┌─ Head 1: Persistence ────────┐        ┌─ Head 2: Runtime ──────────────┐
│  people/*.yaml               │        │  Fastify + Graphology          │
│  stories/*.md                │ ─────► │  in-memory multigraph          │
│  assets/*                    │ hydrate│  FlexSearch index              │
│  _meta/*.yaml                │        │  computed relationship cache   │
│  .git/                       │ ◄───── │                                │
└──────────────────────────────┘  write └────────────────────────────────┘
                                          ▲
                        @parcel/watcher ───┘  hot-patch on external edits
```

**Boot.** Hydration runs in a worker thread so the server never blocks. A tiered cache compares
per-file `mtime`s against `_meta/.graph-cache.json` and re-parses only what changed; the
FlexSearch index is imported from a serialized snapshot the same way. Heavy fields
(`scrapbook_md`, `_gedcom`) are stripped from the in-memory node and lazily re-read from disk on
detail requests — the *slim node* strategy that keeps ~100k people inside the default V8 heap.

**Live edits.** `@parcel/watcher` uses native OS APIs (FSEvents / `ReadDirectoryChangesW` /
inotify) to catch changes made outside the app. Edit a YAML file in your editor and the graph
hot-patches in under 100 ms, reconciling edges by diff rather than reloading.

**Writes.** Every write goes through a `TransactionManager` that debounces a 5-second window and
commits the burst atomically via `isomorphic-git` — in-process, no subprocess spawning. Commits
are currently labelled by subject (`"Update 1 file: Walter Hawthorne"`); operation-aware messages
(`"Add person: …"`, `"Import 47 people from …"`) are part of the Git history work below.

**Spouses.** Computed by the *Henry VIII algorithm*: replay every `marriage` and `divorce` event
in `sort_date` order and see who is left standing.

### Core modules

| Module | Responsibility |
|:---|:---|
| `GraphEngine` | Graph construction, hydration, file watching, hot-patching |
| `BootLoader` | YAML parsing and Zod validation |
| `GraphLogic` | Computed relationships (spouses, children, siblings) |
| `SearchService` | FlexSearch indexing and persistence |
| `TimelineSlicer` | Chronological event assembly with gap detection |
| `TransactionManager` | Debounced, semantically-messaged Git commits |
| `GeocodingService` / `GeonamesDb` | Offline forward and reverse geocoding |

### Stack

**Backend** — Fastify 5, Graphology, Zod 4, FlexSearch, isomorphic-git, Sharp, `read-gedcom`,
`@parcel/watcher`, `node:sqlite`.

**Frontend** — React 19, Vite, TypeScript 6, TanStack Router + Query, Zustand, shadcn/ui
(Radix + Tailwind v4), MapLibre + deck.gl, `react-force-graph-2d`, Milkdown Crepe.

### Layout

```
src/
  core/          GraphEngine, BootLoader, GraphLogic, SearchService, TimelineSlicer,
                 TransactionManager, GeocodingService, GeonamesDb, Thumbnailer,
                 StoryLoader, gedcom/
  api/routes/    people, stories, assets, search, system, auth, gedcom, geocoding, map
  schemas/       Person, Event, Story, Asset, Place, Auth
  server.ts      Fastify setup

client/src/
  routes/        TanStack file-based routes (thin; re-export from features/)
  features/      assets, dashboard, people, search, settings, stories, map
  shared/        api hooks, cross-feature components, lib, store, shadcn/ui primitives

tests/
  api/ core/ schemas/    Vitest
  e2e/                   Playwright
```

Full technical detail lives in [`SPECIFICATION.md`](SPECIFICATION.md), which is authoritative —
discrepancies between spec and code are treated as bugs.

---

## Testing

```bash
npm test                          # 624 backend unit tests
cd client && npm test             # 51 frontend unit tests
npm run test:e2e                  # 33 Playwright CUJ tests
npm run test:visual               # map basemap visual regression baselines
npm run lint                      # backend  (and: cd client && npm run lint)
npm run build                     # tsc --noEmit type check
```

E2E tests start their own backend on `:3000` against a fixture data directory — stop the dev
server first (`lsof -ti :3000 | xargs kill`).

Development is test-driven: a failing test comes before the implementation.
---

## Status

Everything shown above is implemented, including private people and guest mode, the in-app git
history with restore, and GEDCOM import and export. Still open:

- **Guest view of private people** — show living private people as "Living <surname>" instead of
  hiding them
- **Distribution** — scheduled backups on Linux, an Electron desktop wrapper

See [`PROGRESS.md`](PROGRESS.md) for the full phase-by-phase status.

---

## Contributing

Issues and pull requests are welcome. [`CONTRIBUTING.md`](CONTRIBUTING.md) covers the development
setup, the house rules (tests first, the spec is authoritative, no flaky tests), and the checks a
PR has to pass. Open an issue before starting anything substantial — a feature usually needs a
`SPECIFICATION.md` change alongside the code.

One request that applies to issues, pull requests, and screenshots alike: **no real family data.**
Use the synthetic generator for anything you share publicly.

Found a security problem? Don't open a public issue — see [`SECURITY.md`](SECURITY.md).

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

---

## License

[PolyForm Noncommercial License 1.0.0](LICENSE) — free to use, modify, and share for any
noncommercial purpose, including personal and family research. Commercial use requires a separate
license.
