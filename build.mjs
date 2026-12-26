import { build } from 'esbuild';
import { chmod, cp, mkdir, rm, stat } from 'node:fs/promises';

// node-pty ships a prebuilt spawn-helper without the executable bit, and npm no
// longer runs dependency install scripts by default. Without +x every terminal
// fails with "posix_spawnp failed".
if (process.platform !== 'win32') {
  const helper = `node_modules/node-pty/prebuilds/${process.platform}-${process.arch}/spawn-helper`;
  const st = await stat(helper).catch(() => null);
  if (st && (st.mode & 0o111) === 0) await chmod(helper, 0o755);
}

const common = { bundle: true, sourcemap: true, logLevel: 'warning', target: 'es2023' };

await rm('dist', { recursive: true, force: true });
await Promise.all([
  // Core: plain Node program, no Electron imports. Native modules stay
  // external, and so does Slack's client: bundled in, its words sat in the
  // core's own file, which the release check reads as Royal's own and stops
  // on (tools/release-mac.sh; 12-23, 22 finds in the bundled library's code
  // and its source map). It loads from node_modules, which the packaged app
  // has; the undici it leaves to its user (a peer dependency) is Royal's own.
  build({ ...common, entryPoints: ['src/core/main.ts'], outfile: 'dist/core/main.js', platform: 'node', format: 'cjs', external: ['node-pty', '@slack/socket-mode', '@slack/web-api'] }),
  // Royal's approval tool, started by an agent conversation (an MCP server on stdio).
  build({ ...common, entryPoints: ['src/core/iris/ask.ts'], outfile: 'dist/core/ask.js', platform: 'node', format: 'cjs' }),
  // Cleans the folder of a board that has ended: a program of its own, so the core goes on meanwhile (J-119).
  build({ ...common, entryPoints: ['src/core/boards/cleaner.ts'], outfile: 'dist/core/clean.js', platform: 'node', format: 'cjs' }),
  // Asks the same questions again with one thing changed: a program of its own, run by hand (J-124).
  build({ ...common, entryPoints: ['src/core/rerun/main.ts'], outfile: 'dist/core/rerun.js', platform: 'node', format: 'cjs' }),
  // Shell: Electron main process and preload.
  build({ ...common, entryPoints: ['src/shell/main.ts'], outfile: 'dist/shell/main.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/shell/preload.ts'], outfile: 'dist/shell/preload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  // UI: plain HTML page.
  build({ ...common, entryPoints: ['src/ui/app.ts'], outfile: 'dist/ui/app.js', platform: 'browser', format: 'iife' }),
]);
await mkdir('dist/ui', { recursive: true });
await cp('src/ui/index.html', 'dist/ui/index.html');
await cp('src/ui/style.css', 'dist/ui/style.css');
await cp('node_modules/@xterm/xterm/css/xterm.css', 'dist/ui/xterm.css');
for (const icon of ['royal-icon.svg', 'royal-icon.png', 'iris-icon.svg']) await cp(`assets/${icon}`, `dist/ui/${icon}`);
// Rule bundles the core reads (the repo holds only the general example).
await cp('bundles', 'dist/bundles', { recursive: true });
console.log('build ok');
