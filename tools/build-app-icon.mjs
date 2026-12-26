// Baut desktop/ProjektStatusBoard/app.ico aus tools/app-icon.svg (gerendert mit dem installierten Microsoft Edge).
// Das Android-Symbol (Resources/drawable/icon_foreground.xml) enthält dieselben Formen und wird von Hand angepasst.
//
// Aufruf: node tools/build-app-icon.mjs

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const edge = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const sizes = [16, 24, 32, 48, 64, 128, 256];
const svg = readFileSync(join(root, 'tools/app-icon.svg'), 'utf8');
// kleine Größen (Infobereich, Titelleiste): Kachel randlos, Motiv größer und Balken dicker
const small = svg
  .replace('x="8" y="8" width="240" height="240"', 'x="0" y="0" width="256" height="256"')
  .replace('<g id="motiv">', '<g transform="translate(128 124) scale(1.32) translate(-128 -127.5)">')
  .replaceAll('y="176" width="44" height="16"', 'y="168" width="44" height="26"');

const dir = mkdtempSync(join(tmpdir(), 'app-icon-'));
try {
  const page = join(dir, 'icon.html');
  writeFileSync(page, `<pre id="out"></pre><script>
    const svgs = ${JSON.stringify([small, svg])};
    Promise.all(${JSON.stringify(sizes)}.map(size => new Promise(done => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = size;
        c.getContext('2d').drawImage(img, 0, 0, size, size);
        done(c.toDataURL('image/png').split(',')[1]);
      };
      img.src = 'data:image/svg+xml,' + encodeURIComponent(svgs[size <= 32 ? 0 : 1].replace('<svg ', '<svg width="' + size + '" height="' + size + '" '));
    }))).then(list => { document.getElementById('out').textContent = 'PNG:' + list.join(',') + ':ENDE'; });
  </script>`);
  const html = execFileSync(edge, ['--headless', '--disable-gpu', `--user-data-dir=${join(dir, 'profil')}`, '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(page).href],
    { encoding: 'utf8', maxBuffer: 1 << 24, stdio: ['ignore', 'pipe', 'ignore'] });
  const found = html.match(/PNG:([A-Za-z0-9+/=,]+):ENDE/);
  if (!found) throw new Error('Edge hat kein Bild geliefert');
  const pngs = found[1].split(',').map(b => Buffer.from(b, 'base64'));

  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i;
    head[at] = head[at + 1] = size % 256; // 0 steht für 256
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(pngs[i].length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += pngs[i].length;
  });
  writeFileSync(join(root, 'desktop/ProjektStatusBoard/app.ico'), Buffer.concat([head, ...pngs]));
  console.log(`app.ico geschrieben (${sizes.join(', ')} px)`);
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
