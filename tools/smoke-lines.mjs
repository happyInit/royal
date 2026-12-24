// What the picture check printed, by name, against the list of what it should
// print (tools/iris-shot.lines). A scene that stops early, or an app that
// quits before a line, prints nothing, and counting the falses does not see
// it (12-24: the quit scene's line, left out in one run of three).
//   node tools/smoke-lines.mjs <a saved output of tools/iris-shot.mjs> [list]
// A line goes by its text before the first =true or =false, or before ": " on
// a line with no answer; a picture goes by its file name. The list keeps one
// name a line, in the order the check prints them; # starts a note.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIST = fileURLToPath(new URL('./iris-shot.lines', import.meta.url));

export function nameOf(line) {
  if (line.startsWith('smoke shot: ')) return `shot ${basename(line.slice('smoke shot: '.length).trim())}`;
  if (!line.startsWith('smoke: ')) return null;
  const s = line.slice('smoke: '.length);
  const answer = /=(true|false)/.exec(s);
  if (answer) return s.slice(0, answer.index).trim();
  const colon = s.indexOf(': ');
  return (colon < 0 ? s : s.slice(0, colon)).trim();
}

export function readList(file = LIST) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

export function compare(lines, list = readList()) {
  const names = lines.map(nameOf).filter((n) => n !== null);
  const seen = new Set(names);
  const wanted = new Set(list);
  const pictures = names.filter((n) => n.startsWith('shot ')).length;
  const r = {
    lines: names.length - pictures,
    pictures,
    falses: lines.filter((l) => l.startsWith('smoke: ') && /=false\b/.test(l)).length,
    missing: list.filter((n) => !seen.has(n)),
    unlisted: [...seen].filter((n) => !wanted.has(n)),
  };
  return { ...r, ok: r.falses === 0 && r.missing.length === 0 && r.unlisted.length === 0 };
}

export function report(r) {
  return [
    `iris-shot: ${r.ok ? 'ok' : 'FAIL'} (${r.lines} lines, ${r.pictures} pictures; ${r.falses} false, ${r.missing.length} missing, ${r.unlisted.length} not in the list)`,
    ...r.missing.map((n) => `  missing: ${n}`),
    ...r.unlisted.map((n) => `  not in the list: ${n}`),
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = compare(readFileSync(process.argv[2], 'utf8').split('\n'), process.argv[3] ? readList(process.argv[3]) : undefined);
  console.log(report(r));
  process.exitCode = r.ok ? 0 : 1;
}
