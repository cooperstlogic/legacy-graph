// tests/core/authUsers.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import bcrypt from 'bcryptjs';
import { setUserPassword } from '../../src/core/authUsers';
import { loadAuthConfig } from '../../src/api/middleware/auth';

describe('setUserPassword', () => {
    let dataDir: string;
    const authPath = () => path.join(dataDir, '_meta', 'auth.yaml');

    beforeEach(async () => {
        dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auth-users-test-'));
    });

    afterEach(async () => {
        await fs.rm(dataDir, { recursive: true, force: true });
    });

    it('creates auth.yaml with a random secret and the first user', async () => {
        const result = await setUserPassword(dataDir, 'alice', 'correct horse battery');
        expect(result).toEqual({ created: true, configCreated: true });

        const config = await loadAuthConfig(dataDir);
        expect(config).not.toBeNull();
        expect(config!.jwt_secret.length).toBeGreaterThanOrEqual(32);
        expect(config!.users).toHaveLength(1);
        expect(config!.users[0].username).toBe('alice');
        expect(bcrypt.compareSync('correct horse battery', config!.users[0].password_hash)).toBe(true);
    });

    it('makes auth.yaml readable by its owner only', async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        const mode = (await fs.stat(authPath())).mode & 0o777;
        expect(mode).toBe(0o600);
    });

    it('adds a second user, keeping the secret and the first user', async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        const before = await loadAuthConfig(dataDir);

        const result = await setUserPassword(dataDir, 'bob', 'another long password');
        expect(result).toEqual({ created: true, configCreated: false });

        const after = await loadAuthConfig(dataDir);
        expect(after!.jwt_secret).toBe(before!.jwt_secret);
        expect(after!.users.map(u => u.username)).toEqual(['alice', 'bob']);
    });

    it('keeps guest access when adding a user', async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        const config = await loadAuthConfig(dataDir);
        await fs.writeFile(authPath(), (await import('js-yaml')).dump({ ...config, guest_access: true }));
        await setUserPassword(dataDir, 'bob', 'another long password');
        expect((await loadAuthConfig(dataDir))!.guest_access).toBe(true);
    });

    it('makes the first user an admin and later users editors by default', async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        await setUserPassword(dataDir, 'bob', 'another long password');
        const config = await loadAuthConfig(dataDir);
        expect(config!.users.map(u => [u.username, u.role])).toEqual([['alice', 'admin'], ['bob', 'editor']]);
    });

    it('sets the role given', async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        await setUserPassword(dataDir, 'vic', 'another long password', { role: 'viewer' });
        const config = await loadAuthConfig(dataDir);
        expect(config!.users.find(u => u.username === 'vic')!.role).toBe('viewer');
    });

    it("keeps an existing user's role unless a role is given", async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        await setUserPassword(dataDir, 'bob', 'another long password', { role: 'viewer' });
        await setUserPassword(dataDir, 'bob', 'a changed long password');
        expect((await loadAuthConfig(dataDir))!.users[1].role).toBe('viewer');
        await setUserPassword(dataDir, 'bob', 'a changed long password', { role: 'admin' });
        expect((await loadAuthConfig(dataDir))!.users[1].role).toBe('admin');
    });

    it("bumps an existing user's token_version when the password or role changes", async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        expect((await loadAuthConfig(dataDir))!.users[0].token_version ?? 0).toBe(0);
        await setUserPassword(dataDir, 'alice', 'a brand new password');
        expect((await loadAuthConfig(dataDir))!.users[0].token_version).toBe(1);
        await setUserPassword(dataDir, 'alice', 'a brand new password', { role: 'viewer' });
        expect((await loadAuthConfig(dataDir))!.users[0].token_version).toBe(2);
    });

    it('writes the implicit admin role when changing a legacy role-less user', async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        const raw = await fs.readFile(authPath(), 'utf-8');
        await fs.writeFile(authPath(), raw.replace(/\n\s*role: admin/, ''));
        expect((await loadAuthConfig(dataDir))!.users[0].role).toBeUndefined();

        await setUserPassword(dataDir, 'alice', 'a brand new password');
        expect((await loadAuthConfig(dataDir))!.users[0].role).toBe('admin');
    });

    it("changes an existing user's password", async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        const result = await setUserPassword(dataDir, 'alice', 'a brand new password');
        expect(result).toEqual({ created: false, configCreated: false });

        const config = await loadAuthConfig(dataDir);
        expect(config!.users).toHaveLength(1);
        expect(bcrypt.compareSync('a brand new password', config!.users[0].password_hash)).toBe(true);
    });

    it('keeps a custom session_expiry', async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        const raw = await fs.readFile(authPath(), 'utf-8');
        await fs.writeFile(authPath(), raw.replace(/session_expiry: .*/, 'session_expiry: 7d'));
        await setUserPassword(dataDir, 'bob', 'another long password');
        expect((await loadAuthConfig(dataDir))!.session_expiry).toBe('7d');
    });

    it('keeps auth.yaml out of git', async () => {
        await fs.writeFile(path.join(dataDir, '.gitignore'), '# LegacyGraph\n');
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        await setUserPassword(dataDir, 'bob', 'another long password');
        const gitignore = await fs.readFile(path.join(dataDir, '.gitignore'), 'utf-8');
        expect(gitignore).toBe('# LegacyGraph\n_meta/auth.yaml\n');
    });

    it('creates .gitignore if missing', async () => {
        await setUserPassword(dataDir, 'alice', 'correct horse battery');
        expect(await fs.readFile(path.join(dataDir, '.gitignore'), 'utf-8')).toBe('_meta/auth.yaml\n');
    });

    it('rejects a blank username', async () => {
        await expect(setUserPassword(dataDir, '  ', 'correct horse battery')).rejects.toThrow(/username/i);
    });

    it('rejects a short password', async () => {
        await expect(setUserPassword(dataDir, 'alice', 'short')).rejects.toThrow(/at least 12/);
    });
});
