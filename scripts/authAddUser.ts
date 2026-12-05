// Add a login, or change a user's password, in $DATA_DIR/_meta/auth.yaml.
//
//   npm run auth:add-user -- <username>
//   docker compose exec legacy-graph npm run auth:add-user -- <username>
//
// Prompts for the password (input hidden). When stdin is not a terminal, reads it
// from the first line of stdin instead. The server reads auth.yaml at startup:
// restart it afterwards.
import * as readline from 'readline';
import { setUserPassword, MIN_PASSWORD_LENGTH } from '../src/core/authUsers';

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
    const username = process.argv[2];
    const dataDir = process.env.DATA_DIR;
    if (!username || !dataDir) {
        console.error('Usage: DATA_DIR=<data directory> npm run auth:add-user -- <username>');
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

    const { created, configCreated } = await setUserPassword(dataDir, username, password);
    if (configCreated) console.log(`Created ${dataDir}/_meta/auth.yaml: login is now required.`);
    console.log(created ? `Added user ${username.trim()}.` : `Changed the password for ${username.trim()}.`);
    console.log('Restart the server for this to take effect.');
}

main().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
