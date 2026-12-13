// The data folder's .gitignore entry for _meta/auth.yaml is committed by the server at
// startup (SPECIFICATION.md §7.3 Authentication), so backups and restores keep it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import gitLib from 'isomorphic-git';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { createServer } from '../../src/server';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';

const AUTH = {
    jwt_secret: 'auth-gitignore-test-jwt-secret-at-least-32-chars',
    users: [{ username: 'alice', password_hash: '$2a$04$abcdefghijklmnopqrstuuvwxyz0123456789ABCDEFGHIJKLMNOPQ', role: 'admin' }],
};

async function headGitignore(dir: string): Promise<string | null> {
    try {
        const oid = await gitLib.resolveRef({ fs, dir, ref: 'HEAD' });
        const { blob } = await gitLib.readBlob({ fs, dir, oid, filepath: '.gitignore' });
        return Buffer.from(blob).toString('utf-8');
    } catch {
        return null;
    }
}

async function commitCount(dir: string): Promise<number> {
    try {
        return (await gitLib.log({ fs, dir })).length;
    } catch {
        return 0;
    }
}

describe('auth.yaml .gitignore entry at startup', () => {
    let dataDir: string;

    beforeEach(async () => {
        dataDir = createFixtureDataDir('auth-gitignore-test');
        fs.rmSync(path.join(dataDir, '.gitignore'));
        fs.mkdirSync(path.join(dataDir, '_meta'), { recursive: true });
        await gitLib.init({ fs, dir: dataDir });
        await gitLib.setConfig({ fs, dir: dataDir, path: 'user.name', value: 'Server' });
        await gitLib.setConfig({ fs, dir: dataDir, path: 'user.email', value: 'server@test' });
    });

    afterEach(() => {
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    const writeAuth = () => fs.writeFileSync(path.join(dataDir, '_meta', 'auth.yaml'), yaml.dump(AUTH));

    async function boot(options: { initRepo?: boolean } = {}) {
        const server = await createServer({ logger: false, dataDir, ...options });
        await server.close();
    }

    it('commits the .gitignore line auth:add-user wrote but never committed', async () => {
        writeAuth();
        fs.writeFileSync(path.join(dataDir, '.gitignore'), '# LegacyGraph\n_meta/auth.yaml\n');

        await boot();

        expect(await headGitignore(dataDir)).toBe('# LegacyGraph\n_meta/auth.yaml\n');
        const [latest] = await gitLib.log({ fs, dir: dataDir, depth: 1 });
        expect(latest.commit.message.trim()).toBe('Ignore _meta/auth.yaml (logins)');
        const files = await gitLib.listFiles({ fs, dir: dataDir, ref: 'HEAD' });
        expect(files).not.toContain('_meta/auth.yaml');
    });

    it('adds the line when auth.yaml exists without it (a folder restored from a backup)', async () => {
        writeAuth();
        fs.writeFileSync(path.join(dataDir, '.gitignore'), '# LegacyGraph\n');
        await gitLib.add({ fs, dir: dataDir, filepath: '.gitignore' });
        await gitLib.commit({ fs, dir: dataDir, message: 'Initial', author: { name: 'T', email: 't@t' } });

        await boot();

        expect(fs.readFileSync(path.join(dataDir, '.gitignore'), 'utf-8')).toBe('# LegacyGraph\n_meta/auth.yaml\n');
        expect(await headGitignore(dataDir)).toBe('# LegacyGraph\n_meta/auth.yaml\n');
    });

    it('makes no commit when the committed .gitignore already has the line', async () => {
        writeAuth();
        fs.writeFileSync(path.join(dataDir, '.gitignore'), '/_meta/auth.yaml\n');
        await gitLib.add({ fs, dir: dataDir, filepath: '.gitignore' });
        await gitLib.commit({ fs, dir: dataDir, message: 'Initial', author: { name: 'T', email: 't@t' } });

        await boot();

        expect(await commitCount(dataDir)).toBe(1);
    });

    it('commits only the added line, not uncommitted hand edits to .gitignore', async () => {
        writeAuth();
        fs.writeFileSync(path.join(dataDir, '.gitignore'), '# LegacyGraph\n');
        await gitLib.add({ fs, dir: dataDir, filepath: '.gitignore' });
        await gitLib.commit({ fs, dir: dataDir, message: 'Initial', author: { name: 'T', email: 't@t' } });
        fs.writeFileSync(path.join(dataDir, '.gitignore'), '# LegacyGraph\nscratch/\n');

        await boot();

        expect(await headGitignore(dataDir)).toBe('# LegacyGraph\n_meta/auth.yaml\n');
        expect(fs.readFileSync(path.join(dataDir, '.gitignore'), 'utf-8')).toBe('# LegacyGraph\nscratch/\n_meta/auth.yaml\n');
    });

    it('warns when auth.yaml is already tracked in git, and leaves the file in place', async () => {
        writeAuth();
        fs.writeFileSync(path.join(dataDir, '.gitignore'), '# LegacyGraph\n');
        await gitLib.add({ fs, dir: dataDir, filepath: '.gitignore' });
        await gitLib.add({ fs, dir: dataDir, filepath: '_meta/auth.yaml' });
        await gitLib.commit({ fs, dir: dataDir, message: 'Initial', author: { name: 'T', email: 't@t' } });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        try {
            await boot();
            const warnings = warn.mock.calls.map(args => args.join(' '));
            expect(warnings.some(w => w.includes('git rm --cached _meta/auth.yaml'))).toBe(true);
        } finally {
            warn.mockRestore();
        }
        expect(fs.existsSync(path.join(dataDir, '_meta', 'auth.yaml'))).toBe(true);
    });

    it('does not warn when auth.yaml is not tracked', async () => {
        writeAuth();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            await boot();
            expect(warn.mock.calls.map(args => args.join(' ')).some(w => w.includes('auth.yaml'))).toBe(false);
        } finally {
            warn.mockRestore();
        }
    });

    it('keeps the line after a full restore to a commit made before it was committed', async () => {
        const password = 'auth-gitignore-restore-password';
        fs.writeFileSync(path.join(dataDir, '_meta', 'auth.yaml'), yaml.dump({
            ...AUTH, users: [{ username: 'alice', password_hash: bcrypt.hashSync(password, 4), role: 'admin' }],
        }));
        fs.writeFileSync(path.join(dataDir, '.gitignore'), '# LegacyGraph\n');
        await gitLib.add({ fs, dir: dataDir, filepath: '.gitignore' });
        const before = await gitLib.commit({ fs, dir: dataDir, message: 'Before the fix', author: { name: 'T', email: 't@t' } });

        const server = await createServer({ logger: false, dataDir });
        try {
            expect(await headGitignore(dataDir)).toBe('# LegacyGraph\n_meta/auth.yaml\n');
            const login = await server.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password } });
            expect(login.statusCode).toBe(200);
            const token = login.cookies.find(c => c.name === 'token')!.value;

            const res = await server.inject({
                method: 'POST', url: '/api/system/restore', cookies: { token },
                payload: { ref: before, scope: 'full', confirm: true },
            });
            expect(res.statusCode).toBe(200);

            expect(fs.readFileSync(path.join(dataDir, '.gitignore'), 'utf-8')).toBe('# LegacyGraph\n_meta/auth.yaml\n');
            expect(await headGitignore(dataDir)).toBe('# LegacyGraph\n_meta/auth.yaml\n');
        } finally {
            await server.close();
        }
    });

    it('leaves .gitignore alone when there is no auth.yaml', async () => {
        await boot();

        expect(fs.existsSync(path.join(dataDir, '.gitignore'))).toBe(false);
        expect(await commitCount(dataDir)).toBe(0);
    });

    it('starts when the data folder is not a git repository', async () => {
        fs.rmSync(path.join(dataDir, '.git'), { recursive: true, force: true });
        writeAuth();

        // A server starts a repository in a folder without one (§7.4) unless told not to
        await boot({ initRepo: false });

        expect(fs.existsSync(path.join(dataDir, '.git'))).toBe(false);
        expect(fs.readFileSync(path.join(dataDir, '.gitignore'), 'utf-8')).toBe('_meta/auth.yaml\n');
    });
});

describe('snapshot on a repository with no commits', () => {
    it('keeps what .gitignore already holds', async () => {
        const dataDir = createFixtureDataDir('snapshot-gitignore-test');
        try {
            fs.writeFileSync(path.join(dataDir, '.gitignore'), 'scratch/\n_meta/auth.yaml\n');
            await gitLib.init({ fs, dir: dataDir });
            const server = await createServer({ logger: false, dataDir });
            try {
                const res = await server.inject({ method: 'POST', url: '/api/system/snapshot', payload: { name: 'first' } });
                expect(res.statusCode).toBe(200);
            } finally {
                await server.close();
            }
            const content = fs.readFileSync(path.join(dataDir, '.gitignore'), 'utf-8');
            expect(content).toContain('scratch/\n');
            expect(content).toContain('_meta/auth.yaml\n');
            expect(await headGitignore(dataDir)).toBe(content);
        } finally {
            fs.rmSync(dataDir, { recursive: true, force: true });
        }
    });
});
