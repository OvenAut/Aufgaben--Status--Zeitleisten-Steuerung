// Stellt die gebaute Version für „Updates per Knopf“ bereit: EXE und APK samt unterschriebener update.json in <Datenordner>/_updates.
// Aufruf: npm run publish:update -- "Was ist neu"   [--ziel <Datenordner>]
// Ohne --ziel gilt der im Programm gewählte Datenordner (OneDrive); den Rest übernimmt der OneDrive-Client.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const exe = option('--exe') || path.join(root, `dist/desktop-${version}/Projekt-Status-Board.exe`);
const apk = option('--apk') || path.join(root, 'dist/android/at.projektstatusboard.app-Signed.apk');
const announced = option('--version') || version; // nur für Tests
const target = option('--ziel') || fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'Projekt-Status-Board/datenordner.txt'), 'utf8').replace(/^\uFEFF/, '').trim();
const notes = args.join(' ').trim();
if (!fs.statSync(target).isDirectory()) throw new Error(`Kein Ordner: ${target}`);

const dir = path.join(target, '_updates');
fs.mkdirSync(dir, { recursive: true });
const sources = { desktop: [exe, `Projekt-Status-Board-${announced}.exe`], android: [apk, `Projekt-Board-${announced}.apk`] };
const payload = { version: announced, notes };
for (const [platform, [source, file]] of Object.entries(sources)) {
  const data = fs.readFileSync(source);
  payload[platform] = { file, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
}

const text = JSON.stringify(payload);
const temp = path.join(os.tmpdir(), `update-${process.pid}.json`);
fs.writeFileSync(temp, text);
let signature;
try {
  signature = execFileSync('dotnet', ['run', '--project', path.join(root, 'desktop/DevHost'), '-v', 'q', '--',
    '--sign-update', path.join(root, 'desktop/ProjektStatusBoard.Android/local.props'), '--file', temp], { encoding: 'utf8' }).trim().split(/\r?\n/).pop();
} finally {
  fs.rmSync(temp);
}

// erst die Programme, zuletzt die Ankündigung
for (const [source, file] of Object.values(sources)) fs.copyFileSync(source, path.join(dir, file));
fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify({ payload: text, signature }));
const keep = new Set(['update.json', ...Object.values(sources).map(s => s[1])]);
for (const file of fs.readdirSync(dir)) if (!keep.has(file) && /^Projekt-(Status-)?Board-[\d.]+\.(exe|apk)$/.test(file)) fs.rmSync(path.join(dir, file));
console.log(`Version ${announced} liegt in ${dir}`);
