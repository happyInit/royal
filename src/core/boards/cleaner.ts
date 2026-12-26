// The program that cleans one board's folder (clean.ts), started by the core
// when a board has ended, or by hand to see what would go:
//   node dist/core/clean.js <the board's folder> --dry
// It prints one line of JSON (Cleaned). It starts itself once more for each
// folder of packages, to go through its files (clean-packs.ts).
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clean } from './clean';
import { touchedIn } from './clean-packs';
import type { FolderMark } from './clean-said';

// Royal runs it with its own Electron, which takes an app's archive (app.asar) for a folder. Here it is a file.
(process as { noAsar?: boolean }).noAsar = true;
const [dir = '', how = '', mark = '', list] = process.argv.slice(2);
if (dir === '--as-installed') {
  fs.writeSync(1, JSON.stringify(touchedIn(how, mark)));
  process.exit(0);
}
if (!dir || (how !== '--dry' && how !== '--mark')) {
  console.error('clean.js <folder> --dry | --mark <json> <file for the list of what went>');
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
const desk = fs.mkdtempSync(path.join(os.tmpdir(), 'royal-clean-'));
process.on('exit', () => fs.rmSync(desk, { recursive: true, force: true }));
clean(dir, { mark: how === '--mark' ? (JSON.parse(mark) as FolderMark) : null, desk, list, dry: how === '--dry' }).then(
  (out) => process.stdout.write(`${JSON.stringify(out)}\n`, () => process.exit(0)),
  (e: Error) => {
    console.error(e.message);
    process.exit(1);
  },
);
