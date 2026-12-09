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
import { dumpYaml } from './yaml';
import { userRole, type AuthConfig, type Role } from '../schemas/AuthSchema';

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
        // Always write the role: a legacy entry without one keeps its implicit role (admin).
        users[index] = { ...users[index], password_hash: passwordHash, role: options.role ?? userRole(users[index]) };
    } else {
        const role = options.role ?? (users.length === 0 ? 'admin' : 'editor');
        users.push({ username: name, password_hash: passwordHash, role });
    }

    const config: AuthConfig = {
        jwt_secret: existing?.jwt_secret ?? randomBytes(48).toString('base64url'),
        session_expiry: existing?.session_expiry ?? '24h',
        users,
    };

    const metaDir = path.join(dataDir, '_meta');
    await fs.mkdir(metaDir, { recursive: true });
    const authPath = path.join(metaDir, 'auth.yaml');
    const tmpPath = `${authPath}.${process.pid}.tmp`;
    await fs.writeFile(tmpPath, dumpYaml(config), { mode: 0o600 });
    await fs.rename(tmpPath, authPath);
    await fs.chmod(authPath, 0o600);

    await ensureGitignored(dataDir);
    return { created: index < 0, configCreated: !existing };
}

async function ensureGitignored(dataDir: string): Promise<void> {
    const gitignorePath = path.join(dataDir, '.gitignore');
    let content = '';
    try {
        content = await fs.readFile(gitignorePath, 'utf-8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    const lines = content.split(/\r?\n/).map(l => l.trim());
    if (lines.includes(GITIGNORE_ENTRY) || lines.includes(`/${GITIGNORE_ENTRY}`)) return;
    const prefix = content === '' || content.endsWith('\n') ? content : `${content}\n`;
    await fs.writeFile(gitignorePath, `${prefix}${GITIGNORE_ENTRY}\n`);
}
