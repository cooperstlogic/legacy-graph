// src/core/authUsers.ts
//
// Manage logins in /_meta/auth.yaml (used by scripts/authAddUser.ts). The file holds the
// JWT signing secret and password hashes, so it is written owner-only and kept out of
// the data directory's git history.
import * as fs from 'fs/promises';
import * as path from 'path';
import { randomBytes } from 'crypto';
import bcrypt from 'bcryptjs';
import { loadAuthConfig } from '../api/middleware/auth';
import { writeAuthFile } from './AuthStore';
import { AuthUserSchema, userRole, type AuthConfig, type AuthUser, type Role } from '../schemas/AuthSchema';

export const MIN_PASSWORD_LENGTH = 12;
const BCRYPT_ROUNDS = 12;
const GITIGNORE_ENTRY = '_meta/auth.yaml';

/** Add a user, or set an existing user's password. Creates auth.yaml (with a random
 *  JWT secret) when there is none. A new user gets `options.role`, else admin when it is
 *  the first user and editor otherwise; an existing user's role changes only when given,
 *  and is always written out (a role-less legacy entry gets its implicit admin role). */
export async function setUserPassword(
    dataDir: string,
    username: string,
    password: string,
    options: { role?: Role } = {},
): Promise<{ created: boolean; configCreated: boolean }> {
    const name = username.trim();
    if (!name) throw new Error('A username is required.');
    if (password.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }

    const existing = await loadAuthConfig(dataDir);
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const users = existing ? [...existing.users] : [];
    const index = users.findIndex(u => u.username === name);
    if (index >= 0) {
        // A new password or role ends the user's existing sessions. Always write the role:
        // a legacy entry without one keeps its implicit role (admin).
        const tokenVersion = (users[index].token_version ?? 0) + 1;
        users[index] = {
            ...users[index],
            password_hash: passwordHash,
            token_version: tokenVersion,
            role: options.role ?? userRole(users[index]),
        };
    } else {
        const role = options.role ?? (users.length === 0 ? 'admin' : 'editor');
        users.push({ username: name, password_hash: passwordHash, role });
    }

    const config: AuthConfig = {
        ...existing,
        jwt_secret: existing?.jwt_secret ?? randomBytes(48).toString('base64url'),
        session_expiry: existing?.session_expiry ?? '24h',
        users,
    };

    await writeAuthFile(dataDir, config);

    await ensureGitignored(dataDir);
    return { created: index < 0, configCreated: !existing };
}

/** Whether a .gitignore's text ignores `_meta/auth.yaml` (the line this module writes). */
export function ignoresAuthFile(gitignore: string): boolean {
    const lines = gitignore.split(/\r?\n/).map(l => l.trim());
    return lines.includes(GITIGNORE_ENTRY) || lines.includes(`/${GITIGNORE_ENTRY}`);
}

/**
 * Add `_meta/auth.yaml` to the data directory's .gitignore unless it is there. Returns
 * whether it changed the file. It never commits: the server commits the line at startup
 * through its TransactionManager (`commitAuthGitignore`), so the CLI, which can run while
 * the server does, never races the server's commits.
 */
export async function ensureGitignored(dataDir: string): Promise<boolean> {
    const gitignorePath = path.join(dataDir, '.gitignore');
    let content = '';
    try {
        content = await fs.readFile(gitignorePath, 'utf-8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (ignoresAuthFile(content)) return false;
    await fs.writeFile(gitignorePath, withAuthFileIgnored(content));
    return true;
}

/** .gitignore text with the `_meta/auth.yaml` line appended (unchanged if it ignores it already). */
export function withAuthFileIgnored(gitignore: string): string {
    if (ignoresAuthFile(gitignore)) return gitignore;
    const prefix = gitignore === '' || gitignore.endsWith('\n') ? gitignore : `${gitignore}\n`;
    return `${prefix}${GITIGNORE_ENTRY}\n`;
}

// ── In-app user management (SPECIFICATION.md §7.3 User management) ───────────────────
// Pure operations on a config: each returns the new config, or throws UserError.

export const USERNAME_PATTERN = /^[A-Za-z0-9._@-]{1,64}$/;

export class UserError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message);
    }
}

/** What the API shows of a user: never the hash or token version. */
export function publicUser(user: AuthUser): { username: string; role: Role; email: string | null } {
    return { username: user.username, role: userRole(user), email: user.email ?? null };
}

function checkPassword(password: unknown): string {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
        throw new UserError(400, 'VALIDATION_ERROR', `The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    return password;
}

function checkRole(role: unknown): Role {
    if (role !== 'admin' && role !== 'editor' && role !== 'viewer') {
        throw new UserError(400, 'VALIDATION_ERROR', 'The role must be admin, editor or viewer.');
    }
    return role;
}

function checkEmail(email: unknown): string | undefined {
    if (email === null || email === undefined || email === '') return undefined;
    // The schema auth.yaml is loaded with: an address it refuses would stop the server booting.
    if (!AuthUserSchema.shape.email.safeParse(email).success) {
        throw new UserError(400, 'VALIDATION_ERROR', 'The email address is not valid.');
    }
    return email as string;
}

function findIndex(config: AuthConfig, username: string): number {
    const index = config.users.findIndex(u => u.username === username);
    if (index < 0) throw new UserError(404, 'USER_NOT_FOUND', `No user named ${username}.`);
    return index;
}

const hasAdmin = (users: AuthUser[]) => users.some(u => userRole(u) === 'admin');

/** Refuse a change that takes away the last admin (a file that had none is left as it is). */
function assertAnAdminRemains(before: AuthUser[], after: AuthUser[]): void {
    if (hasAdmin(before) && !hasAdmin(after)) {
        throw new UserError(409, 'LAST_ADMIN', 'There must always be at least one admin.');
    }
}

export async function addUser(
    config: AuthConfig,
    input: { username?: unknown; password?: unknown; role?: unknown; email?: unknown },
): Promise<{ config: AuthConfig; user: AuthUser }> {
    const username = typeof input.username === 'string' ? input.username.trim() : '';
    if (!USERNAME_PATTERN.test(username)) {
        throw new UserError(400, 'VALIDATION_ERROR', 'Usernames are 1–64 letters, digits, ".", "_", "@" or "-".');
    }
    const password = checkPassword(input.password);
    const role = checkRole(input.role);
    const email = checkEmail(input.email);
    if (config.users.some(u => u.username === username)) {
        throw new UserError(409, 'USER_EXISTS', `There is already a user named ${username}.`);
    }
    const user: AuthUser = {
        username,
        password_hash: await bcrypt.hash(password, BCRYPT_ROUNDS),
        role,
        ...(email ? { email } : {}),
    };
    return { config: { ...config, users: [...config.users, user] }, user };
}

export async function updateUser(
    config: AuthConfig,
    username: string,
    input: { role?: unknown; password?: unknown; email?: unknown },
): Promise<{ config: AuthConfig; user: AuthUser }> {
    const index = findIndex(config, username);
    const user: AuthUser = { ...config.users[index] };
    let revoke = false;
    if (input.role !== undefined) {
        const role = checkRole(input.role);
        if (role !== userRole(user)) revoke = true;
        user.role = role;
    }
    if (input.password !== undefined) {
        user.password_hash = await bcrypt.hash(checkPassword(input.password), BCRYPT_ROUNDS);
        revoke = true;
    }
    if (input.email !== undefined) {
        const email = checkEmail(input.email);
        if (email) user.email = email;
        else delete user.email;
    }
    if (revoke) user.token_version = (user.token_version ?? 0) + 1;
    const users = config.users.map((u, i) => (i === index ? user : u));
    assertAnAdminRemains(config.users, users);
    return { config: { ...config, users }, user };
}

export function removeUser(config: AuthConfig, username: string): { config: AuthConfig } {
    const index = findIndex(config, username);
    const users = config.users.filter((_, i) => i !== index);
    assertAnAdminRemains(config.users, users);
    if (users.length === 0) throw new UserError(409, 'LAST_ADMIN', 'There must always be at least one admin.');
    return { config: { ...config, users } };
}

/** A user changing their own password: the current one must match. */
export async function changeOwnPassword(
    config: AuthConfig,
    username: string,
    currentPassword: unknown,
    newPassword: unknown,
): Promise<{ config: AuthConfig; user: AuthUser }> {
    const index = findIndex(config, username);
    const existing = config.users[index];
    if (typeof currentPassword !== 'string' || !(await bcrypt.compare(currentPassword, existing.password_hash))) {
        throw new UserError(400, 'WRONG_PASSWORD', 'The current password is not right.');
    }
    return updateUser(config, username, { password: newPassword });
}
