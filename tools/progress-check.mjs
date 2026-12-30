// Checks that a progress file longer than a new session is given is kept whole
// in the file beside it (12-30, src/core/boards/progress.ts), with files of
// this check only. How a board is handed on with it: tools/takeover-check.mjs.
//   node tools/progress-check.mjs
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = mkdtempSync(join(tmpdir(), 'royal-progress-'));
await build({ entryPoints: ['src/core/boards/progress.ts'], bundle: true, platform: 'node', format: 'esm', outfile: join(root, 'progress.mjs'), logLevel: 'error' });
const { setAside, besideOf } = await import(pathToFileURL(join(root, 'progress.mjs')).href);

let failed = 0;
let passed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  ok ? passed++ : failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${String(got).slice(0, 300)}${ok ? '' : ` (want ${want})`}`);
};
let n = 0;
const folder = (text) => {
  const dir = join(root, `b${++n}`);
  mkdirSync(dir);
  if (text !== undefined) write(dir, text);
  return dir;
};
const write = (dir, text) => writeFileSync(join(dir, 'progress.md'), text);
const beside = (dir) => (existsSync(join(dir, 'progress-steps.md')) ? readFileSync(join(dir, 'progress-steps.md'), 'utf8') : null);
const at = (d, h, m) => new Date(2026, 11, d, h, m);
const head = (when) => `# [Royal] ${when}: progress.md as it stood then. Where the two differ, progress.md is right.`;
const copies = (dir) => (beside(dir) ?? '').split('\n').filter((l) => l.startsWith('# [Royal] ') && l.endsWith('progress.md is right.')).length;
// Whether every line of a text stands in another, in the same order.
const within = (text, whole) => {
  const want = text.split('\n').filter((l) => l.trim());
  let i = 0;
  for (const l of whole.split('\n')) if (i < want.length && l === want[i]) i++;
  return i === want.length;
};
const long = `- ${'가나다라 '.repeat(5000)}\n`;

try {
  // 1. A new session gets it whole: nothing is kept.
  const a = folder('# 정한 것\n- 가 안으로 간다\n');
  expect('a short file stays as it is, with nothing beside it', `${setAside(a)} ${beside(a)} ${besideOf(a)}`, 'null null null');
  expect('no file at all', `${setAside(folder())} ${besideOf(null)}`, 'null null');
  expect('as long as a new session is given it is not long, past it it is', `${setAside(folder('가'.repeat(24000)))} ${setAside(folder('가'.repeat(24001)))}`, 'null 24001');

  // 2. A longer one: the whole of it, letter for letter, whatever is in it.
  const text = `  들여쓴 첫 줄\n\n# 결정\n- 가 안으로 간다\n  - 까닭: 되돌리기 쉬움  \n## 버린 것\n- 나 안\n\n# 결정\n- 운영 전환은 사람이 한다\n\n\`\`\`bash\n# 제목이 아니라 주석\n\`\`\`\n| 이름 | 값 |\r\n# [Royal] 앱 고치기\n# [Royal] 2026-12-29 10:00: 배포한 것\n- 나 서비스\n${long}`;
  const b = folder(text);
  expect('a longer one: how long it is', setAside(b, at(30, 19, 40)), text.trim().length);
  expect('it stays as it is', readFileSync(join(b, 'progress.md'), 'utf8') === text, true);
  expect('all of it is beside it, letter for letter, below a line that says when and which of the two is right', beside(b) === `${head('2026-12-30 19:40')}\n\n${text}`, true);
  expect('how much stands there', besideOf(b), beside(b).trim().length);

  // 3. Only added to since: the copy grows, and the same words are there once.
  const more = text.replace('- 나 안\n', '- 나 안\n- 다 안\n') + '- 끝에 더한 줄';
  write(b, more);
  setAside(b, at(31, 9, 0));
  expect('only added to since: the new copy takes the place of the last', beside(b) === `${head('2026-12-31 09:00')}\n\n${more}\n`, true);
  setAside(b, at(31, 9, 5));
  expect('the same file again: one copy still, and no file left over', `${copies(b)} ${readdirSync(b).sort().join(' ')}`, '1 progress-steps.md progress.md');

  // 4. Written anew since, or a line taken out or moved: the last copy stays, and the new one comes after it.
  const first = beside(b);
  const anew = `# 결정\n- 새로 쓴 것\n${long}`;
  write(b, anew);
  setAside(b, at(31, 10, 0));
  expect('written anew since: the last copy stays as it is, and the new one comes after it', beside(b) === `${first}\n${head('2026-12-31 10:00')}\n\n${anew}`, true);
  write(b, `${anew}- 그 뒤에 더한 줄\n`);
  setAside(b, at(31, 11, 0));
  expect('added to after that: only the last copy is taken over', beside(b) === `${first}\n${head('2026-12-31 11:00')}\n\n${anew}- 그 뒤에 더한 줄\n`, true);
  for (const [what, now] of [['a line taken out', anew.replace('- 새로 쓴 것\n', '')], ['two lines that changed places', `- 새로 쓴 것\n# 결정\n${long}`]]) {
    const dir = folder(anew);
    setAside(dir);
    write(dir, now);
    setAside(dir);
    expect(`${what}: both copies are there`, `${copies(dir)} ${beside(dir).includes(anew)} ${beside(dir).includes(now)}`, '2 true true');
  }

  // 5. What sessions wrote there stays where it is, before and after a copy.
  const d = folder(anew);
  writeFileSync(join(d, 'progress-steps.md'), '# 끝난 스텝\n- 첫 스텝을 마침');
  setAside(d, at(30, 8, 5));
  expect('what a session had written there stays, above the copy', beside(d) === `# 끝난 스텝\n- 첫 스텝을 마침\n\n${head('2026-12-30 08:05')}\n\n${anew}`, true);
  writeFileSync(join(d, 'progress-steps.md'), `${beside(d)}- 세션이 옮긴 줄\n`);
  setAside(d);
  expect('and what it wrote below a copy too', `${copies(d)} ${beside(d).includes('- 세션이 옮긴 줄')}`, '2 true');

  // 6. Not through a link, and not where nothing can be written: null, and the session is asked nothing.
  const f = folder(anew);
  const other = join(root, 'other.md');
  writeFileSync(other, '다른 곳의 파일\n');
  symlinkSync(other, join(f, 'progress-steps.md'));
  expect('the file beside it is a link to somewhere else: nothing is written there, nor said of it', `${setAside(f)} ${readFileSync(other, 'utf8').trim()} ${besideOf(f)}`, 'null 다른 곳의 파일 null');
  const g = folder();
  symlinkSync(join(b, 'progress.md'), join(g, 'progress.md'));
  expect('the progress file itself is a link: left alone', `${setAside(g)} ${beside(g)}`, 'null null');
  const h = folder(anew);
  chmodSync(h, 0o500);
  expect('a folder that cannot be written to: nothing is kept', `${setAside(h)} ${beside(h)}`, 'null null');
  chmodSync(h, 0o700);
  // One left by a write that could not be finished is in the way once, not for good.
  const k = folder(anew);
  setAside(k);
  writeFileSync(join(k, `progress-steps.md.${process.pid}`), '쓰다 만 것');
  write(k, `${anew}- 더한 줄\n`);
  expect('a file left half written beside it: nothing is kept that time, and the next time goes on', `${setAside(k)} ${setAside(k) !== null} ${beside(k).endsWith('- 더한 줄\n')} ${readdirSync(k).sort().join(' ')}`, 'null true true progress-steps.md progress.md');

  // 7. Made-up files, changed at random time after time: whatever a copy held is there for good.
  // A generator that keeps every bit (Math.imul), since one that loses the low ones draws the same few files.
  let seed = 20261230;
  const rnd = (k) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % k;
  };
  const drawn = new Set();
  const line = () => {
    const word = ['정함', '확인함', '버림', '다음', '조심', 'config.yaml 3행', '# [Royal] 앱 고치기'][rnd(7)];
    const l = ['# ', '## ', '- ', '  - ', '1. ', '', '```', '| '][rnd(8)] + (rnd(3) ? word : `${word} ${rnd(50)}`) + ['', '', '  ', '\r'][rnd(4)];
    drawn.add(l);
    return l;
  };
  const whole = (list) => `${list.join('\n')}\n${long}`;
  let lost = 0;
  let twice = 0;
  let grew = 0;
  for (let i = 0; i < 400; i++) {
    let list = Array.from({ length: 1 + rnd(30) }, line);
    const dir = folder(whole(list));
    const kept = [];
    for (let turn = 0; turn < 4; turn++) {
      const now = readFileSync(join(dir, 'progress.md'), 'utf8');
      if (setAside(dir) === null) lost++;
      kept.push(now);
      if (kept.some((t) => !beside(dir).split(/^# \[Royal\] \d{4}-.*is right\.$/m).some((part) => within(t, part)))) lost++;
      if (!beside(dir).endsWith(now)) lost++;
      const once = copies(dir);
      setAside(dir);
      if (copies(dir) !== once) twice++;
      // Only added to, or changed anywhere.
      const adds = rnd(2) === 0;
      list = adds ? list.flatMap((x) => (rnd(4) ? [x] : [x, line()])) : list.filter(() => rnd(5)).flatMap((x) => (rnd(6) ? [x] : [x, line()]));
      write(dir, whole(list));
      if (adds) {
        setAside(dir);
        if (copies(dir) !== once) grew++;
        kept.push(whole(list));
      }
    }
  }
  expect('400 made-up files, four times each: lines lost, kept twice, a new copy where one was only added to', `${lost} ${twice} ${grew}`, '0 0 0');
  expect('and they were not the same few', drawn.size > 1000, true);
} catch (e) {
  failed++;
  console.log(`FAIL ${e.stack}`);
}
rmSync(root, { recursive: true, force: true });
console.log(failed ? `progress-check: ${failed} failed (${passed} passed)` : `progress-check: ok (${passed})`);
process.exit(failed ? 1 : 0);
