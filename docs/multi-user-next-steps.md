# Shared multi-user instances: status

Phase 5.9 ("Shared Multi-User Instances" in PROGRESS.md) is complete. The steps of the earlier
handoff landed as stacked branches, one per step:

1. Bugs found during PR #167: batch geocode apply mutating the graph before writing, and story
   edits typed during an auto-save never being saved (`fix/pr167-data-bugs`).
2. Item 4, roles: admin / editor / viewer (`feat/roles`).
3. Item 7, git commits by the signed-in user (`feat/git-authors`).
4. Item 9, session revocation and live `auth.yaml` reloading (`feat/session-revocation`).
5. Item 8, in-app user management (`feat/user-management`).

See SPECIFICATION.md §7.1 (Commit Author) and §7.3 (Roles, Session revocation, User management).

## Still open

Verified while finishing 5.9 (also in PROGRESS.md):

- **Editors can delete asset files through stories.** `DELETE /api/stories/:id/media/:filename`
  and `DELETE /api/stories/:id` unlink asset files from disk, while every other file deletion is
  admin-only. Git keeps the files, so this is recoverable; decide whether editors should only
  unlink there.
- **Author in the git log UI** waits for Phase 5.8, which builds the Settings history log and
  the person History tab.
- **Phase 5.6** (private persons, guest mode).
- Notes from #167, not scheduled: `PUT /api/people/:id` writes unvalidated request fields to the
  YAML; saving an event right after uploading media to it can drop the upload's link.
- **Backups**: the README covers setting up `backup/backup.sh`, but not restoring (clone the
  backup remote as the data folder, copy `auth.yaml` back from the local copy, restart).
