// Add a login, or change a user's password, in $DATA_DIR/_meta/auth.yaml.
//
//   npm run auth:add-user -- <username> [--role admin|editor|viewer]
//   docker compose exec legacy-graph npm run auth:add-user -- <username> [--role ...]
//
// A new user gets --role, else admin if it is the first user and editor otherwise. For an
// existing user the role changes only when --role is given.
//
// Prompts for the password (input hidden). When stdin is not a terminal, reads it
// from the first line of stdin instead. A running server picks up changes on its next
// request; changing a password or role ends that user's sessions. Creating auth.yaml
// turns login on when the server restarts (a server that already requires a login, whose
// file was deleted, picks up the new one at once).
import * as readline from 'readline';
import { setUserPassword, MIN_PASSWORD_LENGTH } from '../src/core/authUsers';
import { ROLES, RoleSchema, type Role } from '../src/schemas/AuthSchema';

async function promptHidden(question: string): Promise<string> {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    // Echo nothing while the password is typed.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- readline internal used to mute echo
    const rlAny = rl as any;
    const write = rlAny._writeToOutput?.bind(rl);
    return new Promise(resolve => {
        rl.question(question, answer => {
            rl.close();
            process.stdout.write('\n');
            resolve(answer);
        });
        rlAny._writeToOutput = (s: string) => { if (s.startsWith(question)) write?.(s); };
    });
}

async function readStdinLine(): Promise<string> {
    const rl = readline.createInterface({ input: process.stdin });
    for await (const line of rl) {
        rl.close();
        return line;
    }
    return '';
}

async function main() {
    const args = process.argv.slice(2);
    let role: Role | undefined;
    const roleAt = args.findIndex(a => a === '--role' || a.startsWith('--role='));
    if (roleAt >= 0) {
        const raw = args[roleAt].includes('=') ? args[roleAt].split('=')[1] : args[roleAt + 1];
        const parsed = RoleSchema.safeParse(raw);
        if (!parsed.success) {
            console.error(`--role must be one of: ${ROLES.join(', ')}`);
            process.exit(2);
        }
        role = parsed.data;
        args.splice(roleAt, args[roleAt].includes('=') ? 1 : 2);
    }
    const username = args[0];
    const dataDir = process.env.DATA_DIR;
    if (!username || !dataDir) {
        console.error('Usage: DATA_DIR=<data directory> npm run auth:add-user -- <username> [--role admin|editor|viewer]');
        process.exit(2);
    }

    let password: string;
    if (process.stdin.isTTY) {
        password = await promptHidden(`Password for ${username} (at least ${MIN_PASSWORD_LENGTH} characters): `);
        const again = await promptHidden('Repeat the password: ');
        if (password !== again) {
            console.error('The passwords do not match.');
            process.exit(1);
        }
    } else {
        password = await readStdinLine();
    }

    const { created, configCreated } = await setUserPassword(dataDir, username, password, { role });
    console.log(created ? `Added user ${username.trim()}.` : `Changed the password for ${username.trim()}; their sessions have ended.`);
    if (configCreated) {
        console.log(`Created ${dataDir}/_meta/auth.yaml with a new secret: login is now required.`);
        console.log('A server started without a login needs a restart to turn login on. A server that still requires one '
            + 'picks the new file up at once, and everyone must sign in again.');
    }
}

main().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
