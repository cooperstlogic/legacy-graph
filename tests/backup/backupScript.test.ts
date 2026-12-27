/**
 * backup/backup.sh: pushes the data repository to its backup remote.
 *
 * Runs the real script against a temporary data repository and a bare remote. The script is
 * zsh (scheduled by backup/install.sh), so these tests are skipped where zsh is missing.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../backup/backup.sh');
const ZSH = ['/bin/zsh', '/usr/bin/zsh'].find(p => existsSync(p));
/** Keep the machine's git config (signing, hooks, default branch) out of these repositories. */
// XDG_CONFIG_HOME: git reads ~/.config/git/ignore even without a global config.
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: '/dev/null' };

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

    it('does not count Finder\'s .DS_Store files as uncommitted changes', () => {
        commit('assets/.DS_Store', 'x', 'Commit a .DS_Store by mistake');
        writeFileSync(path.join(data, 'assets', '.DS_Store'), 'changed');
        writeFileSync(path.join(data, '.DS_Store'), 'x');
        mkdirSync(path.join(data, 'stories'));
        writeFileSync(path.join(data, 'stories', '.DS_Store'), 'x');
        writeFileSync(path.join(data, 'people', 'b.yaml'), 'id: b\n');
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(output).toContain('1 uncommitted change(s) not included');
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

    /** Remote refs under refs/heads/detached/. */
    function detachedRefs(): Record<string, string> {
        return Object.fromEntries(Object.entries(remoteRefs()).filter(([r]) => r.startsWith('refs/heads/detached/')));
    }

    /** A full restore checks out an older commit detached; edits then commit on top of it. */
    function restoreTo(sha: string) {
        git(data, 'checkout', '-q', '--detach', sha);
    }

    it('keeps "latest" at the current HEAD', () => {
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(remoteRefs()['refs/heads/latest']).toBe(git(data, 'rev-parse', 'HEAD'));
    });

    it('re-pushes a snapshot deleted and re-created under the same name', () => {
        git(data, 'tag', '-a', 'snapshot-1', '-m', 'First');
        expect(runBackup().status).toBe(0);
        git(data, 'tag', '-d', 'snapshot-1');
        commit('people/b.yaml', 'id: b\n', 'Add person: B');
        git(data, 'tag', '-a', 'snapshot-1', '-m', 'Second');

        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(remoteRefs()['refs/tags/snapshot-1']).toBe(git(data, 'rev-parse', 'refs/tags/snapshot-1'));
    });

    it('backs up edits on a detached HEAD (after a full restore) and warns', () => {
        const first = git(data, 'rev-parse', 'HEAD');
        commit('people/b.yaml', 'id: b\n', 'Add person: B');
        git(data, 'tag', 'snapshot-1');
        restoreTo(first);
        const edited = commit('people/a.yaml', 'id: a\nedited: true\n', 'Update person: A');

        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(output).toMatch(/WARNING: .*detached/);
        const refs = remoteRefs();
        expect(refs[`refs/heads/detached/${edited.slice(0, 12)}`]).toBe(edited);
        expect(refs['refs/heads/latest']).toBe(edited);
        expect(refs['refs/heads/main']).toBe(git(data, 'rev-parse', 'main'));
        expect(refs['refs/tags/snapshot-1']).toBeDefined();
    });

    it('moves the detached backup forward as edits continue', () => {
        restoreTo(git(data, 'rev-parse', 'HEAD'));
        const firstEdit = commit('people/x.yaml', 'x\n', 'Edit 1');
        expect(runBackup().status).toBe(0);
        const secondEdit = commit('people/y.yaml', 'y\n', 'Edit 2');
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(detachedRefs()).toEqual({ [`refs/heads/detached/${firstEdit.slice(0, 12)}`]: secondEdit });
    });

    it("keeps the first restore's edits after a second restore", () => {
        const first = git(data, 'rev-parse', 'HEAD');
        restoreTo(first);
        const one = commit('people/x.yaml', 'x\n', 'Edit on first restore');
        expect(runBackup().status).toBe(0);
        restoreTo(first);
        const two = commit('people/y.yaml', 'y\n', 'Edit on second restore');

        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(detachedRefs()).toEqual({
            [`refs/heads/detached/${one.slice(0, 12)}`]: one,
            [`refs/heads/detached/${two.slice(0, 12)}`]: two,
        });
        expect(remoteRefs()['refs/heads/latest']).toBe(two);
    });

    it('neither warns nor adds a branch on a detached HEAD with no new edits', () => {
        restoreTo(git(data, 'rev-parse', 'HEAD'));
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(output).not.toContain('WARNING');
        expect(detachedRefs()).toEqual({});
    });

    it('removes a detached backup once a branch holds its edits', () => {
        restoreTo(git(data, 'rev-parse', 'HEAD'));
        commit('people/x.yaml', 'x\n', 'Edit after restore');
        expect(runBackup().status).toBe(0);
        git(data, 'switch', '-q', '-c', 'restored');   // Settings → Git Status → Create branch

        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(detachedRefs()).toEqual({});
        expect(remoteRefs()['refs/heads/restored']).toBe(git(data, 'rev-parse', 'HEAD'));
    });

    it('restoring with clone --branch latest brings back the edits made after a restore', () => {
        const old = git(data, 'rev-parse', 'HEAD');
        commit('people/b.yaml', 'id: b\n', 'Add person: B');   // main moves on, then is rolled back
        restoreTo(old);
        commit('people/a.yaml', 'id: a\nedited: 1\n', 'Edit after restore');
        git(data, 'switch', '-q', '-c', 'restored');
        const current = commit('people/a.yaml', 'id: a\nedited: 2\n', 'Edit on branch');
        expect(runBackup().status).toBe(0);

        const restoredDir = path.join(root, 'restored-data');
        git(root, 'clone', '-q', '--branch', 'latest', remote, restoredDir);
        expect(git(restoredDir, 'rev-parse', 'HEAD')).toBe(current);
    });

    it('keeps working in a data folder restored from a backup (on branch latest)', () => {
        expect(runBackup().status).toBe(0);
        const restoredDir = path.join(root, 'restored-data');
        git(root, 'clone', '-q', '--branch', 'latest', remote, restoredDir);
        git(restoredDir, 'remote', 'rename', 'origin', 'backup');
        data = restoredDir;
        const next = commit('people/c.yaml', 'id: c\n', 'Add person: C');

        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(remoteRefs()['refs/heads/latest']).toBe(next);
    });

    it('copies auth.yaml and drops copies older than 14 days', () => {
        mkdirSync(path.join(data, '_meta'), { recursive: true });
        writeFileSync(path.join(data, '_meta/auth.yaml'), 'users: []\n');
        writeFileSync(path.join(data, '.gitignore'), '_meta/auth.yaml\n');
        mkdirSync(path.join(local, 'auth'), { recursive: true });
        writeFileSync(path.join(local, 'auth/auth-2000-01-01.yaml'), 'old\n');

        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        const today = new Date();
        const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        expect(readdirSync(path.join(local, 'auth'))).toEqual([`auth-${day}.yaml`]);
        expect(output).not.toContain('WARNING');
    });

    it('warns when auth.yaml is not ignored by git (it could be pushed)', () => {
        mkdirSync(path.join(data, '_meta'), { recursive: true });
        writeFileSync(path.join(data, '_meta/auth.yaml'), 'users: []\n');
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(output).toMatch(/WARNING: .*auth\.yaml.*\.gitignore/);
    });

    it('warns when auth.yaml is tracked in git, even though .gitignore lists it', () => {
        commit('_meta/auth.yaml', 'users: []\n', 'Oops: add logins');
        commit('.gitignore', '_meta/auth.yaml\n', 'Ignore logins');
        const { status, output } = runBackup();
        expect(status, output).toBe(0);
        expect(output).toMatch(/WARNING: .*auth\.yaml.*tracked.*rm --cached _meta\/auth\.yaml/);
        expect(output).not.toMatch(/not in the data folder's \.gitignore/);
    });

    it('names the log it was given in a failure message (LG_BACKUP_LOG)', () => {
        writeFileSync(path.join(root, 'not-a-folder'), '');
        const { status, output } = runBackup({
            LG_BACKUP_LOCAL: path.join(root, 'not-a-folder'),
            LG_BACKUP_LOG: '/var/log/custom-backup.log',
        });
        expect(status).toBe(1);
        expect(output).toContain('a step failed, see /var/log/custom-backup.log');
    });

    it("names this platform's log by default (macOS ~/Library/Logs, else XDG state)", () => {
        writeFileSync(path.join(root, 'not-a-folder'), '');
        const home = path.join(root, 'home');
        const { status, output } = runBackup({
            LG_BACKUP_LOCAL: path.join(root, 'not-a-folder'),
            HOME: home,
            XDG_STATE_HOME: '',
        });
        expect(status).toBe(1);
        const log = process.platform === 'darwin'
            ? `${home}/Library/Logs/legacy-graph-backup.log`
            : `${home}/.local/state/legacy-graph/backup.log`;
        expect(output).toContain(`a step failed, see ${log}`);
    });

    it('fails when a branch on the remote has moved on (branches are never forced)', () => {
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
