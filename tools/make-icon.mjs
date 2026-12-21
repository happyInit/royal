// Draws assets/royal-icon.svg into assets/royal-icon.png for the Dock: 1024 px
// on the macOS icon grid (the art 824 px in the middle, the rest clear).
// Run again only when the icon changes: npx electron tools/make-icon.mjs
import { app, BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = readFileSync(path.join(root, 'assets', 'royal-icon.svg')).toString('base64');
const html = `<!doctype html><html><body style="margin:0;background:transparent">
<img src="data:image/svg+xml;base64,${svg}" style="position:absolute;left:100px;top:100px;width:824px;height:824px">
</body></html>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
  // Wait until the picture is decoded and two frames are drawn.
  await win.webContents.executeJavaScript(
    'new Promise((r) => { const i = document.images[0]; const go = () => requestAnimationFrame(() => requestAnimationFrame(() => r(true))); i.complete ? go() : (i.onload = go); })',
  );
  const image = await win.webContents.capturePage();
  writeFileSync(path.join(root, 'assets', 'royal-icon.png'), image.toPNG());
  const { width, height } = image.getSize();
  console.log(`wrote assets/royal-icon.png ${width}x${height}`);
  app.quit();
});
