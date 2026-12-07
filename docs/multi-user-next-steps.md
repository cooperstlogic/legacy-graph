# Shared multi-user instances: next steps

Handoff for finishing PROGRESS.md "Phase 5.9 — Shared Multi-User Instances" after PR #167
(optimistic concurrency, item 5). Paste the prompt below into a new Claude Code session at the
repository root. Open bugs found during #167 are also listed under PROGRESS.md "Known Bugs".

## Open findings from PR #167

Two bugs to fix (step 1 of the prompt); neither has a failing test yet, so confirm each first:

1. **Batch geocode apply changes the graph before it writes.** In `POST /api/geocoding/batch/apply`
   (`src/api/routes/geocoding.ts`), `currentPerson = { ...oldSlim, ... }` is a shallow copy, so
   `event.location = update.place` and `event.site_name = ...` change the event objects held by the
   in-memory graph node before `PersonSchema.parse` and the write. If either fails, the graph no
   longer matches disk, and the `oldSlim` passed to `applyWriteSideEffects` is already the new data.
   The same `update.place` object is also shared by every matching event, and `resolvedAt` is set on
   it in place.
2. **Story edits typed during an auto-save may never be saved.** In
   `client/src/features/stories/StoryDetailPage.tsx`, `doSave` awaits the PUT and then calls
   `setIsDirty(false)` even if the user typed while the save was in flight, so those edits are not
   auto-saved and leaving the page doesn't warn.

Notes, not scheduled (also in PROGRESS.md "Known Bugs"):

- `PUT /api/people/:id` validates the merged object with `PersonSchema.parse` but writes the
  unparsed `merged`, so unknown fields in the request body reach the YAML (only `_version`,
  `_computed` and `timeline` are stripped).
- Saving an event right after uploading media to it, before the person refetches, can drop the
  upload's link: the dialog builds `events` from the cached person. Sub-second window.

## Prompt

```text
Continue the self-hosting work on LegacyGraph: make it safe for several people to share one instance.

Status: Phase 6.1 (single-user self-hosting), SEC-2 (stored XSS) and Phase 5.9 item 5 (optimistic concurrency, PR #167) are merged. Read docs/multi-user-next-steps.md, PROGRESS.md "Phase 5.9 — Shared Multi-User Instances" and "Known Bugs", and SPECIFICATION.md §5.4, §5.5, §7.1, §7.3 and §7.4 before starting. Pull main first.

Rules (CLAUDE.md): TDD, with a failing test before the code; spec-first, so write any spec change in SPECIFICATION.md before the code; update PROGRESS.md; all of npm test, npm run test:e2e, npm run lint and cd client && npm run lint must pass before each PR. Don't tolerate flaky tests; find the root cause. Work on a branch off main, one PR per step below.

## Step 1 — Two data bugs found during PR #167 (one PR)

Reproduce each with a failing test before fixing. If one turns out not to be real, say so and drop it.

1. Batch geocode apply changes the graph before it writes. In POST /api/geocoding/batch/apply (src/api/routes/geocoding.ts), `currentPerson = { ...oldSlim, ... }` is a shallow copy, so `event.location = update.place` and `event.site_name = ...` change the event objects held by the in-memory graph node, before PersonSchema.parse and writePersonFile. If parse or the write fails partway, the graph no longer matches disk, and `oldSlim` passed to applyWriteSideEffects is already the new data. The shared `update.place` object is also mutated (resolvedAt) and reused across events. Build new event and place objects instead, and make a failure leave both the graph and the file as they were. Prefer loadFullPerson and writePersonFile in src/api/versioning.ts.

2. Story edits typed during an auto-save may never be saved. In client/src/features/stories/StoryDetailPage.tsx, doSave awaits the PUT and then calls setIsDirty(false), even if the user typed while the save was in flight. Those keystrokes are then not dirty: auto-save doesn't run again, and the navigation blocker doesn't warn on leaving. Only clear dirty when the saved content and frontmatter equal the current ones, for example by comparing against what was sent or using a change counter. Cover it with an e2e test that types during a slow save. Playwright's page.route can delay the PUT.

Move both out of PROGRESS.md "Known Bugs" open items and docs/multi-user-next-steps.md when fixed.

## Step 2 — Phase 5.9 item 4: roles (one PR)

Add `role: admin | editor | viewer` to AuthUserSchema (src/schemas/AuthSchema.ts). Existing auth.yaml users without a role must keep working; decide the default and spec it. `npm run auth:add-user` gets a role option. Make sure the first user can become admin.
- viewer: read-only; every write route returns 403 { code: "FORBIDDEN" }.
- editor: normal editing.
- admin only: GEDCOM replace-import (wipes the data dir), POST /api/system/rebuild, POST /api/system/restore, snapshot deletion, permanent asset deletion (DELETE /api/people/:id/media/:filename?permanent=true and DELETE /api/assets/:filename?force=true), and DELETE /api/people/:id. Review every route and list in the spec which role each needs.
- Enforce roles in one place (a route-level option or a hook keyed on the matched route, like the auth guard in src/api/middleware/auth.ts), never by the raw URL.
- When auth is off (no auth.yaml), everything behaves as today.
- Client: GET /api/auth/session returns the role; hide or disable controls the user can't use, and handle a 403 with a clear toast. Add e2e coverage for a viewer and an editor (see tests/e2e/self-hosted-login.test.ts and authFixture.ts).

## Step 3 — Phase 5.9 item 7: git commits by the signed-in user (one PR)

TransactionManager (src/core/TransactionManager.ts) batches writes for 5 s and commits as the git config author or `LegacyGraph <legacygraph@localhost>`. Pass the author into writeFile, removeFile and trackFile. Routes already have `requestUsername(request)` in src/api/versioning.ts. Split a batch so each commit has a single author, or decide and spec an alternative such as Co-authored-by trailers. Email: a configurable per-user email in auth.yaml or `<username>@legacygraph.local`. Keep the batched-commit message rules from §7.1 and the poison-entry fix described in Known Bugs. Show the author in the Settings git log and the person History tab if they don't already. Optional: let the 409 CONFLICT `modified_by` (EditCoordinator) fall back to the last commit's author after a restart; spec it if you do.

## Step 4 — Phase 5.9 item 9: session revocation (one PR)

Add a per-user `token_version` in auth.yaml, put it in the JWT, and check it in verifyToken. Changing a password, removing a user or changing a role makes their old tokens invalid at once. auth.yaml is read only at boot today: decide how the server picks up changes (in-process when changed through the API; on change or on restart when changed with the CLI) and spec it. Logout can stay cookie-clearing only, or bump the version for a "sign out everywhere" action; spec your choice.

## Step 5 — Phase 5.9 item 8: in-app user management (one PR)

Do this after steps 2 and 4: it needs roles and revocation. Admin-only Settings section and API to list users, add a user, set a role, reset a password and remove a user. Any user can change their own password (current password required). Same password rules as src/core/authUsers.ts (at least 12 characters, bcrypt cost 12). Write auth.yaml atomically with mode 0600, as authUsers.ts does, and never through git (it is gitignored). Don't allow removing or demoting the last admin. Rate-limit the password endpoints like login. Changes take effect without a restart, and revoke sessions through step 4.

At the end, update PROGRESS.md (Completed Phases rows, strike through items 4, 7, 8 and 9) and docs/multi-user-next-steps.md, and say what is left for self-hosting completeness. Candidates: CI for PRs (Phase 6.3), backup restore docs, and anything you found along the way, with each finding verified before you report it.
```

Order: roles before git authorship, and revocation before user management (4 → 7 → 9 → 8),
because user management depends on both roles and revocation: removing a user or resetting a
password should end their sessions at once.
