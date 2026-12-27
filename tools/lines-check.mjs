// How Royal's programs speak to each other (src/core/lines.ts), alone and
// through the built core with a stand-in claude (no real agent, no network).
//   node build.mjs && node tools/lines-check.mjs
// 12-27: a board read a document with U+2028 in it, every answer that carried
// its words came cut in two and was thrown away, and its card never opened.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { build } from 'esbuild';
import { writeFakeClaude } from './fake-claude.mjs';

const require = createRequire(import.meta.url);
const electron = require('electron');
let failed = 0;
let passed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};
const root = mkdtempSync(join(tmpdir(), 'royal-lines-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const LS = '\u2028';
const PS = '\u2029';
let core;

try {
  // ---- 1. The two functions alone.
  await build({ entryPoints: ['src/core/lines.ts'], outfile: join(root, 'lines.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'warning' });
  const { eachLine, jsonLine, lineId } = require(join(root, 'lines.cjs'));
  const read = async (pieces, reader = eachLine) => {
    const s = new PassThrough();
    const got = [];
    reader(s, (l) => got.push(l));
    for (const p of pieces) s.write(p);
    s.end();
    await wait(20);
    return got;
  };
  const words = `앞${LS}가운데${PS}뒤\u0085끝\r글`;
  expect('a line ends at \\n and nowhere else', JSON.stringify(await read([`${words}\n둘\n`])) === JSON.stringify([words, '둘']), true);
  const bytes = Buffer.from('{"말":"가나다 😀 라"}\n{"n":2}\n');
  let whole = 0;
  for (let i = 1; i < bytes.length; i++) if (JSON.stringify(await read([bytes.subarray(0, i), bytes.subarray(i)])) === JSON.stringify(['{"말":"가나다 😀 라"}', '{"n":2}'])) whole++;
  expect('a letter cut between two pieces is put together, wherever the cut', whole, bytes.length - 1);
  expect('empty lines, several in one piece, and one left without its end', JSON.stringify(await read(['a\n\nb\nc'])), '["a","","b","c"]');
  const big = 'x'.repeat(8 << 20);
  const from = Date.now();
  const bigGot = await read(Array.from({ length: 1024 }, (_, i) => big.slice(i * 8192, (i + 1) * 8192)).concat('\n'));
  expect('8 MB in pieces of 8 KB comes whole, and soon', `${bigGot[0]?.length} ${Date.now() - from < 2000}`, `${8 << 20} true`);
  const line = jsonLine({ t: words });
  const byReadline = await read([line], (s, on) => createInterface({ input: s }).on('line', on));
  expect('a written line is one line to readline too, and the same value', `${byReadline.length} ${JSON.parse(byReadline[0]).t === words}`, '1 true');
  expect('the call a line answers, from a line that cannot be read', `${lineId('{"id":12,"result":{"a')} ${lineId('{"event":"x"')} ${lineId('"id":3,')}`, '12 null null');

  // ---- 2. Nothing in the source reads lines or text another way.
  const files = readdirSync('src', { recursive: true }).map(String).filter((f) => f.endsWith('.ts') && f !== join('core', 'lines.ts'));
  // A piece of bytes made text by itself: added to words, or put in them.
  const pieces = (s) => [...s.matchAll(/'data', \((\w+): Buffer\) =>/g)].some(({ 1: d, index }) => new RegExp(`\\+= ?(?:String\\()?${d}\\b(?!\\.length)|\\+= ?\`[^\`]*\\$\\{${d}\\b`).test(s.slice(index, index + 400)));
  const reads = (s) => /node:readline|createInterface\(|\+= ?\w+\.toString\(/.test(s) || pieces(s);
  const forms = ['(out += d)', '{\n  out += String(d);', "(out += d.toString('utf8'))", '(out += `${d}`)', '{ size += d.length; all.push(d); }'];
  expect('each way to make a piece of bytes text by itself is seen here', forms.map((f) => reads(`p.on('data', (d: Buffer) => ${f}`)).join(' '), 'true true true true false');
  const bad = files.filter((f) => reads(readFileSync(join('src', f), 'utf8')));
  expect('no other reader of lines, and no text put together from pieces read one by one', bad.join(' '), '');
  const writes = files.filter((f) => /\.(write|end)\((`\$\{JSON\.stringify|JSON\.stringify)/.test(readFileSync(join('src', f), 'utf8')) && f !== join('core', 'boards', 'cleaner.ts'));
  expect('every line another program reads is written the same way', writes.join(' '), '');

  // ---- 3. Through the core.
  const [home, bin, data, work, rec] = ['home', 'bin', 'data', 'work', 'rec'].map((d) => join(root, d));
  for (const d of [home, bin, data, work, rec]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
  writeFakeClaude(bin, rec);
  core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, ROYAL_AI_WORK: 'off', HOME: home }, stdio: ['pipe', 'pipe', 'ignore'] });
  const pending = new Map();
  let nextId = 1;
  let raw = 0;
  eachLine(core.stdout, (l) => {
    if (l.includes(LS) || l.includes(PS)) raw++;
    const m = JSON.parse(l);
    const p = m.event ? undefined : pending.get(m.id);
    pending.delete(m.id);
    if (p) (m.error ? p.no(new Error(m.error.message)) : p.yes(m.result));
  });
  const asked = (id, ms = 15000) =>
    new Promise((yes, no) => {
      pending.set(id, { yes, no });
      setTimeout(() => pending.delete(id) && no(new Error('no answer')), ms);
    });
  // As they are, not as escapes: the core takes both.
  const call = (method, params = {}) => {
    const id = nextId++;
    const a = asked(id);
    core.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    return a;
  };
  const view = (id) => call('boards.view', { id });
  const until = async (what, cond) => {
    for (const t = Date.now(); !(await cond()); await wait(50)) if (Date.now() - t > 15000) throw new Error(`timed out waiting for ${what}`);
  };
  const reports = (v) => v.records.filter((r) => r.kind === 'report').length;
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  await call('iris.folder', { folder: work });

  const b = await call('boards.open', { task: 'LINESEP 문서를 읽는 판' });
  await until('the report', async () => reports(await view(b.id)) === 1);
  let v = await view(b.id);
  // The two after the board's own naming.
  const results = v.log.filter((e) => !e.me && e.ev.type === 'toolResult').map((e) => e.ev.text).slice(-2);
  expect('a board that read a document with U+2028 opens, its words whole', JSON.stringify(results) === JSON.stringify([`one${LS}two${PS}three`, `one${LS}two${PS}three`]), true);
  await call('boards.raise', { id: b.id, text: `LINESEP 앞${LS}뒤${PS}끝` });
  await until('the reply', async () => reports(await view(b.id)) === 2);
  v = await view(b.id);
  expect('the person’s words with them arrive whole, and so does the reply', `${v.raised.text === `LINESEP 앞${LS}뒤${PS}끝`} ${v.words.includes(`앞${LS}뒤${PS}끝`)}`, 'true true');
  expect('the core writes them as escapes', raw, 0);

  const w = await call('boards.open', { task: 'LONGWRITE 40000' });
  await until('the approval', async () => (await view(w.id)).asks.length === 1);
  await call('boards.answer', { id: w.id, ask: (await view(w.id)).asks[0].id, allow: true });
  await until('the reply', async () => reports(await view(w.id)) === 1);
  expect('long Korean words the person allowed come back whole', /came back whole \d+/.test((await view(w.id)).words), true);

  const broken = asked(900001).then(() => 'answered', (e) => e.message);
  core.stdin.write('{"id":900001,"method":"boards.list","params":{"cut\n');
  expect('a call that cannot be read is answered, not left waiting', await broken, '앱 안에서 온 말을 읽지 못했습니다');
} catch (e) {
  console.error('check failed:', e.message);
  failed++;
} finally {
  core?.stdin.end();
  await wait(400);
  rmSync(root, { recursive: true, force: true });
  console.log(failed ? `lines-check: ${failed} failed (${passed} passed)` : `lines-check: ok (${passed})`);
  process.exitCode = failed ? 1 : 0;
}
