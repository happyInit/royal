// The program that cleans one board's folder (clean.ts), started by the core
// when a board has ended, or by hand to see what would go:
//   node dist/core/clean.js <the board's folder> --dry
// (with '' '' and '{"name":"trial"}' after it, the folder for trials is left out of the look: it goes whole.)
// It prints one line of JSON (Cleaned). It starts itself once more for each
// folder of packages, to go through its files (clean-packs.ts).
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clean } from './clean';
import { touchedIn } from './clean-packs';
import type { FolderMark } from './clean-said';
import type { Trial } from './clean-trial';

// Royal runs it with its own Electron, which takes an app's archive (app.asar) for a folder. Here it is a file.
(process as { noAsar?: boolean }).noAsar = true;
const [dir = '', how = '', mark = '', list, trial] = process.argv.slice(2);
if (dir === '--as-installed') {
  fs.writeSync(1, JSON.stringify(touchedIn(how, mark)));
  process.exit(0);
}
if (!dir || (how !== '--dry' && how !== '--mark')) {
  console.error('clean.js <folder> --dry | --mark <json> <file for the list of what went> [<json of the folder for trials>]');
  process.exit(2);
}
// The person's work comes first: it may run for minutes.
try {
  os.setPriority(10);
} catch {
  // As it is, then.
}
// Royal is gone, or the computer shuts down: stop here, with all that was set
// aside back in its place (clean.ts). The next start goes on with it.
const stop = (): never => process.exit(3);
if (how === '--mark') process.stdin.on('end', stop).resume();
for (const s of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) process.on(s, stop);
// (Made where it is needed: on a full disk there is no room for it until some has gone.)
const desk = path.join(os.tmpdir(), `royal-clean-${process.pid}-${randomBytes(6).toString('hex')}`);
process.on('exit', () => fs.rmSync(desk, { recursive: true, force: true }));
clean(dir, { mark: how === '--mark' ? (JSON.parse(mark) as FolderMark) : null, desk, list, dry: how === '--dry', trial: trial ? (JSON.parse(trial) as Trial) : null }).then(
  (out) => process.stdout.write(`${JSON.stringify(out)}\n`, () => process.exit(0)),
  (e: Error) => {
    console.error(e.message);
    process.exit(1);
  },
);
