/**
 * backup/install.sh: schedules backup/backup.sh nightly (SPECIFICATION.md §7.4, Backup schedule).
 *
 * Runs the real installer against a temporary HOME. `uname`, `id`, `launchctl`, `systemctl`,
 * `loginctl` and `crontab` are stubs that record their calls; PATH holds only the stubs and
 * links to the machine's other tools, so the real user's LaunchAgents, systemd units and
 * crontab are never reachable. Skipped where zsh is missing (CI installs it).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
    chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REPO = path.resolve(__dirname, '../..');
const INSTALL = path.join(REPO, 'backup/install.sh');
const BACKUP = path.join(REPO, 'backup/backup.sh');
const ZSH = ['/bin/zsh', '/usr/bin/zsh'].find(p => existsSync(p));
const STUBBED = ['uname', 'id', 'launchctl', 'systemctl', 'loginctl', 'crontab'];

/** Each stub appends `name args…` to $STUB_LOG. */
const STUBS: Record<string, string> = {
    uname: 'echo "${STUB_UNAME:-Linux}"',
    id: 'case "$1" in -u) echo "${STUB_UID:-1000}" ;; -un) echo tester ;; *) exit 2 ;; esac',
    launchctl: '',
    loginctl: 'echo "${STUB_LINGER:-no}"',
    systemctl: '[ "$2" = show-environment ] && [ -n "$STUB_NO_SYSTEMD" ] && exit 1\nexit 0',
    crontab: [
        'case "$1" in',
        '  -l) [ -n "$STUB_CRONTAB_ERROR" ] && { echo "$STUB_CRONTAB_ERROR" >&2; exit 1; }',
        '      [ -f "$STUB_CRONTAB" ] || { echo "no crontab for user" >&2; exit 1; }; cat "$STUB_CRONTAB" ;;',
        '  -) cat > "$STUB_CRONTAB" ;;',
        '  -r) [ -f "$STUB_CRONTAB" ] || { echo "no crontab for user" >&2; exit 1; }; rm "$STUB_CRONTAB" ;;',
        '  *) exit 2 ;;',
        'esac',
    ].join('\n'),
};

describe.skipIf(!ZSH)('backup/install.sh', () => {
    let root: string;
    let home: string;
    let stubs: string;
    let sys: string;
    let calls: string;
    let crontabFile: string;

    const unitDir = () => path.join(home, '.config/systemd/user');
    const service = () => path.join(unitDir(), 'legacy-graph-backup.service');
    const timer = () => path.join(unitDir(), 'legacy-graph-backup.timer');
    const linuxLog = () => path.join(home, '.local/state/legacy-graph/backup.log');
    const plist = () => path.join(home, 'Library/LaunchAgents/com.legacygraph.backup.plist');

    /**
     * Links every tool in the system folders except the stubbed ones. Names are tracked, not
     * checked with existsSync: that follows links, so a dangling one (Ubuntu ships some, and
     * its /bin is /usr/bin, listing each name twice) would be linked a second time (EEXIST).
     */
    function linkSystemTools() {
        const linked = new Set(STUBBED);
        for (const dir of ['/bin', '/usr/bin', '/usr/sbin', '/sbin']) {
            if (!existsSync(dir)) continue;
            for (const name of readdirSync(dir)) {
                if (linked.has(name)) continue;
                linked.add(name);
                symlinkSync(path.join(dir, name), path.join(sys, name));
            }
        }
    }

    function stub(name: string) {
        const file = path.join(stubs, name);
        writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> "$STUB_LOG"\n${STUBS[name]}\n`);
        chmodSync(file, 0o755);
    }

    function install(args: string[] = [], env: Record<string, string> = {}) {
        const result = spawnSync(ZSH!, [INSTALL, ...args], {
            encoding: 'utf8',
            env: {
                HOME: home,
                PATH: `${stubs}:${sys}`,
                STUB_LOG: calls,
                STUB_CRONTAB: crontabFile,
                LG_BACKUP_NOTIFY: '0',
                ...env,
            },
        });
        return { status: result.status, output: result.stdout + result.stderr };
    }

    const callLog = () => (existsSync(calls) ? readFileSync(calls, 'utf8') : '');
    const crontab = () => readFileSync(crontabFile, 'utf8');

    beforeEach(() => {
        root = mkdtempSync(path.join(tmpdir(), 'lg-install-'));
        home = path.join(root, 'home');
        stubs = path.join(root, 'stubs');
        sys = path.join(root, 'sys');
        calls = path.join(root, 'calls.log');
        crontabFile = path.join(root, 'crontab');
        for (const d of [home, stubs, sys]) mkdirSync(d);
        linkSystemTools();
        for (const name of STUBBED) stub(name);
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    describe('Linux with systemd', () => {
        it('installs a user service and a nightly timer, and enables the timer', () => {
            const { status, output } = install();
            expect(status, output).toBe(0);

            const unit = readFileSync(service(), 'utf8');
            expect(unit).toContain('Type=oneshot');
            // zsh as PATH finds it, not resolved: a resolved Nix or Homebrew store path goes stale on upgrade
            expect(unit).toMatch(new RegExp(`^ExecStart="${sys}/zsh" "${BACKUP}"$`, 'm'));
            expect(unit).not.toContain('Documentation=');
            expect(unit).toContain(`StandardOutput=append:${linuxLog()}`);
            expect(unit).toContain(`StandardError=append:${linuxLog()}`);
            expect(unit).toContain(`Environment="LG_BACKUP_LOG=${linuxLog()}"`);

            const t = readFileSync(timer(), 'utf8');
            expect(t).toContain('OnCalendar=*-*-* 03:45:00');
            expect(t).toContain('Persistent=true');
            expect(t).toContain('WantedBy=timers.target');

            expect(existsSync(path.dirname(linuxLog()))).toBe(true);
            expect(callLog()).toContain('systemctl --user daemon-reload');
            expect(callLog()).toContain('systemctl --user enable --now legacy-graph-backup.timer');
            expect(callLog()).not.toMatch(/^crontab -$/m);   // reading it (for an old line) is fine
            expect(callLog()).not.toContain('launchctl');
            expect(output).toContain(linuxLog());
        });

        it('passes the backup settings set at install time, and leaves unset ones to .env', () => {
            const { status, output } = install([], {
                LG_DATA_DIR: '/srv/family data',
                LG_BACKUP_REMOTE: 'offsite',
            });
            expect(status, output).toBe(0);
            const unit = readFileSync(service(), 'utf8');
            expect(unit).toContain('Environment="LG_DATA_DIR=/srv/family data"');
            expect(unit).toContain('Environment="LG_BACKUP_REMOTE=offsite"');
            expect(unit).not.toContain('LG_BACKUP_LOCAL');
        });

        it('escapes % in settings (a systemd specifier)', () => {
            const { status, output } = install([], { LG_BACKUP_LOCAL: '/srv/100%' });
            expect(status, output).toBe(0);
            expect(readFileSync(service(), 'utf8')).toContain('Environment="LG_BACKUP_LOCAL=/srv/100%%"');
        });

        it('follows XDG_CONFIG_HOME and XDG_STATE_HOME', () => {
            const config = path.join(root, 'cfg');
            const state = path.join(root, 'state');
            const { status, output } = install([], { XDG_CONFIG_HOME: config, XDG_STATE_HOME: state });
            expect(status, output).toBe(0);
            const unit = readFileSync(path.join(config, 'systemd/user/legacy-graph-backup.service'), 'utf8');
            expect(unit).toContain(`StandardOutput=append:${state}/legacy-graph/backup.log`);
        });

        it('is idempotent: a second install leaves the same units', () => {
            expect(install([], { LG_BACKUP_REMOTE: 'offsite' }).status).toBe(0);
            const first = [readFileSync(service(), 'utf8'), readFileSync(timer(), 'utf8')];
            const { status, output } = install([], { LG_BACKUP_REMOTE: 'offsite' });
            expect(status, output).toBe(0);
            expect([readFileSync(service(), 'utf8'), readFileSync(timer(), 'utf8')]).toEqual(first);
            expect(readdirSync(unitDir()).sort()).toEqual(['legacy-graph-backup.service', 'legacy-graph-backup.timer']);
        });

        it('replaces a crontab line from an earlier install without systemd', () => {
            writeFileSync(crontabFile, '0 * * * * /usr/bin/true\n');
            expect(install([], { STUB_NO_SYSTEMD: '1' }).status).toBe(0);
            const { status, output } = install();
            expect(status, output).toBe(0);
            expect(existsSync(timer())).toBe(true);
            expect(crontab()).toBe('0 * * * * /usr/bin/true\n');
        });

        it('installs the timer and exits 0 when crontab is not installed', () => {
            rmSync(path.join(stubs, 'crontab'));
            const { status, output } = install();
            expect(status, output).toBe(0);
            expect(existsSync(timer())).toBe(true);
            expect(callLog()).toContain('systemctl --user enable --now legacy-graph-backup.timer');
        });

        it('run prefers the systemd unit when a crontab line is also installed', () => {
            expect(install([], { STUB_NO_SYSTEMD: '1', LG_DATA_DIR: path.join(root, 'no-such-data') }).status).toBe(0);
            mkdirSync(unitDir(), { recursive: true });
            writeFileSync(service(), '[Service]\n');
            const { status, output } = install(['run']);
            expect(status, output).toBe(0);
            expect(callLog()).toContain('systemctl --user start --no-block legacy-graph-backup.service');
            expect(existsSync(linuxLog())).toBe(false);   // the cron command did not run
        });

        it('says how to turn lingering on when it is off, and not when it is on', () => {
            expect(install().output).toContain('loginctl enable-linger');
            expect(install([], { STUB_LINGER: 'yes' }).output).not.toContain('loginctl enable-linger');
        });

        it('run starts the service now', () => {
            expect(install().status).toBe(0);
            const { status, output } = install(['run']);
            expect(status, output).toBe(0);
            expect(callLog()).toContain('systemctl --user start --no-block legacy-graph-backup.service');
        });

        it('uninstall disables the timer and removes both units', () => {
            expect(install().status).toBe(0);
            const { status, output } = install(['uninstall']);
            expect(status, output).toBe(0);
            expect(callLog()).toContain('systemctl --user disable --now legacy-graph-backup.timer');
            expect(existsSync(service())).toBe(false);
            expect(existsSync(timer())).toBe(false);
        });
    });

    describe('Linux without systemd (cron fallback)', () => {
        const noSystemd = { STUB_NO_SYSTEMD: '1' };
        const marker = '# legacy-graph-backup';

        it('adds a nightly crontab line and keeps the other lines', () => {
            writeFileSync(crontabFile, '0 * * * * /usr/bin/true\n');
            const { status, output } = install([], { ...noSystemd, LG_BACKUP_REMOTE: 'offsite' });
            expect(status, output).toBe(0);

            const lines = crontab().trim().split('\n');
            expect(lines[0]).toBe('0 * * * * /usr/bin/true');
            expect(lines).toHaveLength(2);
            const line = lines[1];
            expect(line.startsWith('45 3 * * * ')).toBe(true);
            expect(line.endsWith(` ${marker}`)).toBe(true);
            expect(line).toContain('LG_BACKUP_REMOTE=offsite');
            expect(line).toContain(`LG_BACKUP_LOG=${linuxLog()}`);
            expect(line).toContain(`${BACKUP} >> ${linuxLog()} 2>&1`);
            expect(line).not.toContain('LG_DATA_DIR');
            expect(existsSync(service())).toBe(false);
            expect(existsSync(path.dirname(linuxLog()))).toBe(true);
        });

        it('falls back to cron when systemctl is not installed', () => {
            rmSync(path.join(stubs, 'systemctl'));
            const { status, output } = install();
            expect(status, output).toBe(0);
            expect(crontab()).toContain(marker);
        });

        it('quotes settings for the shell and escapes % for cron', () => {
            const { status, output } = install([], { ...noSystemd, LG_DATA_DIR: '/srv/family data', LG_BACKUP_LOCAL: '/srv/100%' });
            expect(status, output).toBe(0);
            expect(crontab()).toContain('LG_DATA_DIR=/srv/family\\ data');
            expect(crontab()).toContain('LG_BACKUP_LOCAL=/srv/100\\%');
        });

        it('is idempotent and replaces an older line of its own', () => {
            writeFileSync(crontabFile, `0 * * * * /usr/bin/true\n45 3 * * * /old/backup.sh ${marker}\n`);
            expect(install([], noSystemd).status).toBe(0);
            const once = crontab();
            const { status, output } = install([], noSystemd);
            expect(status, output).toBe(0);
            expect(crontab()).toBe(once);
            expect(crontab().split('\n').filter(l => l.includes(marker))).toHaveLength(1);
            expect(crontab()).not.toContain('/old/backup.sh');
            expect(crontab()).toContain('0 * * * * /usr/bin/true');
        });

        it('run runs the installed command now, writing to the log', () => {
            const missing = path.join(root, 'no-such-data');
            expect(install([], { ...noSystemd, LG_DATA_DIR: missing }).status).toBe(0);
            const { status } = install(['run'], noSystemd);
            expect(status).toBe(1);   // backup.sh fails: the data folder does not exist
            expect(readFileSync(linuxLog(), 'utf8')).toContain(`FAILED: LG_DATA_DIR is not a git repository: ${missing}`);
        });

        it('uninstall removes its line and keeps the others', () => {
            writeFileSync(crontabFile, '0 * * * * /usr/bin/true\n');
            expect(install([], noSystemd).status).toBe(0);
            const { status, output } = install(['uninstall'], noSystemd);
            expect(status, output).toBe(0);
            expect(crontab()).toBe('0 * * * * /usr/bin/true\n');
        });

        it('aborts and leaves the crontab untouched when it cannot be read', () => {
            writeFileSync(crontabFile, '0 * * * * /usr/bin/true\n');
            const { status, output } = install([], { ...noSystemd, STUB_CRONTAB_ERROR: 'crontab: cannot open spool: Permission denied' });
            expect(status).not.toBe(0);
            expect(output).toMatch(/could not read the crontab.*Permission denied/);
            expect(crontab()).toBe('0 * * * * /usr/bin/true\n');
            expect(callLog()).not.toMatch(/^crontab -$/m);
        });

        it('uninstall with no other lines removes the crontab with crontab -r', () => {
            expect(install([], noSystemd).status).toBe(0);
            const { status, output } = install(['uninstall'], noSystemd);
            expect(status, output).toBe(0);
            expect(callLog()).toMatch(/^crontab -r$/m);
            expect(existsSync(crontabFile)).toBe(false);
        });

        it('fails with a message when neither systemd nor crontab is available', () => {
            rmSync(path.join(stubs, 'systemctl'));
            rmSync(path.join(stubs, 'crontab'));
            const { status, output } = install();
            expect(status).not.toBe(0);
            expect(output).toMatch(/neither a systemd user manager nor crontab/);
        });
    });

    it('uninstall succeeds when nothing is installed', () => {
        const { status, output } = install(['uninstall'], { STUB_NO_SYSTEMD: '1' });
        expect(status, output).toBe(0);
        expect(callLog()).not.toMatch(/^crontab -r?$/m);
    });

    it('refuses to run as root', () => {
        for (const action of ['install', 'run', 'uninstall']) {
            const { status, output } = install([action], { STUB_UID: '0' });
            expect(status).not.toBe(0);
            expect(output).toMatch(/not as root/);
        }
        expect(callLog()).not.toMatch(/^(systemctl|crontab|launchctl)/m);
    });

    it('rejects a setting that contains a newline or another control character, changing nothing', () => {
        for (const value of ['/srv/a\nb', '/srv/a\tb', '/srv/a\x1bb']) {
            const { status, output } = install([], { LG_DATA_DIR: value });
            expect(status).not.toBe(0);
            expect(output).toMatch(/LG_DATA_DIR contains a control character/);
        }
        expect(existsSync(unitDir())).toBe(false);
        expect(callLog()).not.toMatch(/^(systemctl --user (enable|daemon-reload)|crontab -)/m);
    });

    it('run fails when no schedule is installed', () => {
        const { status, output } = install(['run'], { STUB_NO_SYSTEMD: '1' });
        expect(status).not.toBe(0);
        expect(output).toMatch(/not installed/);
    });

    describe('macOS', () => {
        const mac = { STUB_UNAME: 'Darwin' };

        it('installs the LaunchAgent with the settings and the log', () => {
            const { status, output } = install([], { ...mac, LG_BACKUP_REMOTE: 'offsite' });
            expect(status, output).toBe(0);
            const p = readFileSync(plist(), 'utf8');
            const log = path.join(home, 'Library/Logs/legacy-graph-backup.log');
            expect(p).toContain(`<string>${BACKUP}</string>`);
            expect(p).toContain('<key>LG_BACKUP_REMOTE</key><string>offsite</string>');
            expect(p).toContain(`<key>LG_BACKUP_LOG</key><string>${log}</string>`);
            expect(p).not.toContain('LG_DATA_DIR');
            expect(p).toContain(`<key>StandardOutPath</key><string>${log}</string>`);
            expect(callLog()).toMatch(/launchctl bootstrap gui\/\d+ /);
            expect(callLog()).not.toContain('systemctl');
            expect(callLog()).not.toContain('crontab');
        });

        it('is idempotent: re-installing unloads the old agent first', () => {
            expect(install([], mac).status).toBe(0);
            const first = readFileSync(plist(), 'utf8');
            expect(install([], mac).status).toBe(0);
            expect(readFileSync(plist(), 'utf8')).toBe(first);
            expect(callLog().match(/launchctl bootout/g)).toHaveLength(2);
        });

        it('run kicks the agent and uninstall removes it', () => {
            expect(install([], mac).status).toBe(0);
            expect(install(['run'], mac).status).toBe(0);
            expect(callLog()).toMatch(/launchctl kickstart gui\/\d+\/com\.legacygraph\.backup/);
            expect(install(['uninstall'], mac).status).toBe(0);
            expect(existsSync(plist())).toBe(false);
        });
    });
});
