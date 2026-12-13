# Shared multi-user instances: status

Phase 5.9 ("Shared Multi-User Instances" in PROGRESS.md) is complete, and so are the items it
left open (author in the git log UI, Phase 5.6 private people and guest mode, the backup restore
procedure). The steps landed as stacked branches, one per step:

1. Bugs found during PR #167: batch geocode apply mutating the graph before writing, and story
   edits typed during an auto-save never being saved (`fix/pr167-data-bugs`).
2. Item 4, roles: admin / editor / viewer (`feat/roles`).
3. Item 7, git commits by the signed-in user (`feat/git-authors`).
4. Item 9, session revocation and live `auth.yaml` reloading (`feat/session-revocation`).
5. Item 8, in-app user management (`feat/user-management`).

See SPECIFICATION.md §7.1 (Commit Author) and §7.3 (Roles, Session revocation, User management).

Nothing for shared instances is tracked here any more. Open work, including what touches shared
instances ("Living Surname" for guests, Linux backup scheduling), is in PROGRESS.md under
Remaining Work.
