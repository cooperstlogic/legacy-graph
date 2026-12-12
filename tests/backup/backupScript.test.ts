/**
 * backup/backup.sh: pushes the data repository to its backup remote.
 *
 * Runs the real script against a temporary data repository and a bare remote. The script is
 * zsh (it runs as a macOS LaunchAgent), so these tests are skipped where zsh is missing.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../backup/backup.sh');
const ZSH = ['/bin/zsh', '/usr/bin/zsh'].find(p => existsSync(p));
/** Keep the machine's git config (signing, hooks, default branch) out of these repositories. */
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function git(dir: string, ...args: string[]): string {
    return execFileSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        env: {
            ...process.env,
            ...GIT_ENV,
            GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
        },
    }).trim();
}

describe.skipIf(!ZSH)('backup/backup.sh', () => {
    let root: string;
    let data: string;
    let remote: string;
    let local: string;

    function commit(file: string, content: string, message: string): string {
        mkdirSync(path.dirname(path.join(data, file)), { recursive: true });
        writeFileSync(path.join(data, file), content);
        git(data, 'add', file);
        git(data, 'commit', '-q', '-m', message);
        return git(data, 'rev-parse', 'HEAD');
    }

    function runBackup(env: Record<string, string> = {}) {
        const result = spawnSync(ZSH!, [SCRIPT], {
            encoding: 'utf8',
            env: {
                ...process.env,
                ...GIT_ENV,
                LG_DATA_DIR: data,
                LG_BACKUP_REMOTE: 'backup',
                LG_BACKUP_LOCAL: local,
                LG_BACKUP_NOTIFY: '0',
                ...env,
            },
        });
        return { status: result.status, output: result.stdout + result.stderr };
    }

    /** `refs/heads/main` → sha, as the remote has them. */
    function remoteRefs(): Record<string, string> {
        const out = git(remote, 'for-each-ref', '--format=%(refname) %(objectname)');
        return Object.fromEntries(out.split('\n').filter(Boolean).map(l => l.split(' ')));
    }

    beforeEach(() => {
        root = mkdtempSync(path.join(tmpdir(), 'lg-backup-'));
        data = path.join(root, 'data');
        remote = path.join(root, 'remote.git');
        local = path.join(root, 'local');
        mkdirSync(data);
        git(data, 'init', '-q', '-b', 'main');
        git(root, 'init', '-q', '--bare', remote);
        git(data, 'remote', 'add', 'backup', remote);
        commit('people/a.yaml', 'id: a\n', 'Add person: A');
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it('pushes the current branch', () => {
        const head = git(data, 'rev-parse', 'HEAD');
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(remoteRefs()['refs/heads/main']).toBe(head);
    });

    it('fails with a clear message when the remote is missing', () => {
        git(data, 'remote', 'remove', 'backup');
        const { status, output } = runBackup();
        expect(status).toBe(1);
        expect(output).toContain("no git remote 'backup'");
    });

    it('pushes snapshots (tags), including annotated ones', () => {
        git(data, 'tag', 'snapshot-light');
        git(data, 'tag', '-a', 'snapshot-annotated', '-m', 'Before import');
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        const refs = remoteRefs();
        expect(refs['refs/tags/snapshot-light']).toBeDefined();
        expect(refs['refs/tags/snapshot-annotated']).toBeDefined();
    });

    it('pushes branches other than the current one', () => {
        git(data, 'branch', 'after-restore');
        commit('people/b.yaml', 'id: b\n', 'Add person: B');
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        const refs = remoteRefs();
        expect(refs['refs/heads/main']).toBe(git(data, 'rev-parse', 'main'));
        expect(refs['refs/heads/after-restore']).toBe(git(data, 'rev-parse', 'after-restore'));
    });

    it('backs up a detached HEAD (after a full restore) and warns', () => {
        const first = git(data, 'rev-parse', 'HEAD');
        commit('people/b.yaml', 'id: b\n', 'Add person: B');
        git(data, 'tag', 'snapshot-1');
        // A full restore checks out an older commit detached; edits then commit on top of it.
        git(data, 'checkout', '-q', '--detach', first);
        const edited = commit('people/a.yaml', 'id: a\nedited: true\n', 'Update person: A');

        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(output).toMatch(/WARNING: .*detached/);
        const refs = remoteRefs();
        expect(refs['refs/heads/detached-HEAD-backup']).toBe(edited);
        expect(refs['refs/heads/main']).toBe(git(data, 'rev-parse', 'main'));
        expect(refs['refs/tags/snapshot-1']).toBeDefined();
    });

    it('replaces the detached-HEAD backup after another restore', () => {
        const first = git(data, 'rev-parse', 'HEAD');
        git(data, 'checkout', '-q', '--detach', first);
        commit('people/x.yaml', 'x\n', 'Edit on first restore');
        expect(runBackup().status).toBe(0);

        git(data, 'checkout', '-q', '--detach', first);
        const second = commit('people/y.yaml', 'y\n', 'Edit on second restore');
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(remoteRefs()['refs/heads/detached-HEAD-backup']).toBe(second);
    });

    it('fails when a branch on the remote has moved on (never force-pushes branches)', () => {
        expect(runBackup().status).toBe(0);
        const clone = path.join(root, 'clone');
        git(root, 'clone', '-q', '--branch', 'main', remote, clone);
        writeFileSync(path.join(clone, 'other.txt'), 'x');
        git(clone, 'add', 'other.txt');
        git(clone, 'commit', '-q', '-m', 'Elsewhere');
        git(clone, 'push', '-q', 'origin', 'main');

        commit('people/c.yaml', 'id: c\n', 'Add person: C');
        const { status, output } = runBackup();
        expect(status).toBe(1);
        expect(output).toContain('git push');
        expect(remoteRefs()['refs/heads/main']).toBe(git(clone, 'rev-parse', 'HEAD'));
    });
});
