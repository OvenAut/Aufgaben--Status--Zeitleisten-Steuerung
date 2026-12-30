// Speicherung über die API (DevHost = dieselbe BoardApi wie in der Desktop-App)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'board-'));
const port = 4200 + Math.floor(Math.random() * 300); // ohne die Ports, die fetch sperrt
let host;

const call = async (method, url, body) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/${url}`, { method, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};
const file = (...p) => path.join(data, ...p);
const read = (...p) => fs.readFileSync(file(...p), 'utf8');
const A = { id: 'a', title: 'Prüfen', status: 'Offen' };

before(async () => {
  host = spawn('dotnet', [path.join(root, 'desktop/DevHost/bin/Debug/net11.0/DevHost.dll'), '--port', String(port), '--data', data, '--public', path.join(root, 'public')], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await call('GET', 'health'); return; } catch { await new Promise(r => setTimeout(r, 200)); }
  }
  throw new Error('DevHost startet nicht');
});
after(async () => {
  const done = new Promise(r => host.once('exit', r));
  host.kill();
  await done;
  fs.rmSync(data, { recursive: true, force: true });
});

test('Speichern, Zeitstempel und Protokoll', async () => {
  assert.equal((await call('GET', 'projects/P/tasks')).data.firstStart, true);
  const first = await call('PUT', 'projects/P/tasks?rev=', [A]);
  assert.equal(first.status, 200);
  assert.ok(first.data.tasks[0].createdAt);
  const second = await call('PUT', `projects/P/tasks?rev=${first.data.revision}`, [{ ...A, status: 'Erledigt' }]);
  assert.ok(second.data.tasks[0].doneAt);
  assert.equal(second.data.tasks[0].prevStatus, 'Offen');
  assert.equal((await call('GET', 'projects/P/tasks')).data.revision, second.data.revision);
  assert.deepEqual((await call('GET', 'projects/P/history')).data.map(e => e.action), ['erstellt', 'geändert']);
});

test('Soll-Termine werden gespeichert, aber nicht protokolliert, und lassen sich entfernen', async () => {
  await call('PUT', 'projects/Soll/tasks', [A]);
  const r = await call('PUT', 'projects/Soll/tasks', [{ ...A, plannedEnd: '2026-11-02' }]);
  assert.deepEqual([r.data.logged, r.data.tasks[0].plannedEnd], [0, '2026-11-02']);
  assert.equal((await call('PUT', 'projects/Soll/tasks', [A])).data.tasks[0].plannedEnd, undefined);
});

test('veralteter Stand überschreibt nichts', async () => {
  const { revision } = (await call('PUT', 'projects/Zwei/tasks', [A])).data;
  await call('PUT', `projects/Zwei/tasks?rev=${revision}`, [A, { id: 'x', title: 'Fenster 1' }]);
  const r = await call('PUT', `projects/Zwei/tasks?rev=${revision}`, [A, { id: 'y', title: 'Fenster 2' }]);
  assert.deepEqual([r.status, r.data.code, r.data.tasks.map(t => t.id)], [409, 'conflict', ['a', 'x']]);
  assert.match(read('Zwei', 'tasks.json'), /Fenster 1/);
});

test('beschädigte Datei bleibt erhalten, bis ein Stand gewählt ist', async () => {
  await call('PUT', 'projects/Kaputt/tasks', [A]);
  await call('PUT', 'projects/Kaputt/tasks', [A, { id: 'b', title: 'B' }]);
  for (const content of ['[{"id":"a"', '', '{}']) {
    fs.writeFileSync(file('Kaputt', 'tasks.json'), content);
    const get = await call('GET', 'projects/Kaputt/tasks');
    assert.deepEqual([get.status, get.data.code], [503, 'damaged']);
    assert.equal((await call('PUT', 'projects/Kaputt/tasks?rev=', [])).status, 503);
    assert.equal(read('Kaputt', 'tasks.json'), content);
  }
  assert.ok((await call('GET', 'projects')).data.some(p => p.name === 'Kaputt'));
  const daily = (await call('GET', 'projects/Kaputt/backups')).data.find(b => b.tasks === 1);
  const r = await call('POST', 'projects/Kaputt/restore', { name: daily.name });
  assert.deepEqual([r.status, r.data.tasks.length], [200, 1]);
  assert.ok(fs.readdirSync(file('Kaputt', 'backups')).some(n => n.endsWith('_defekt.json')));
});

test('Import hebt den Stand davor auf; Wiederherstellen nimmt keine Pfade an', async () => {
  await call('PUT', 'projects/Import/tasks', [A]);
  await call('PUT', 'projects/Import/tasks', [A, { id: 'b', title: 'B' }]);
  await call('PUT', 'projects/Import/tasks?reason=import', [{ id: 'neu', title: 'Neu' }]);
  const backup = (await call('GET', 'projects/Import/backups')).data.find(b => b.name.endsWith('_vorher.json'));
  assert.equal(backup.tasks, 2);
  assert.equal((await call('POST', 'projects/Import/restore', { name: '../tasks.json' })).status, 404);
  assert.equal((await call('POST', 'projects/Import/restore', { name: backup.name })).data.tasks.length, 2);
});

test('Papierkorb: löschen und zurückholen, auch wenn der Name wieder vergeben ist', async () => {
  await call('PUT', 'projects/Weg/tasks', [A]);
  await call('DELETE', 'projects/Weg');
  await call('PUT', 'projects/Weg/tasks', []);
  const entry = (await call('GET', 'trash')).data.find(t => t.name === 'Weg');
  assert.equal(entry.tasks, 1);
  assert.equal((await call('POST', 'trash/restore', { id: '..' })).status, 404);
  assert.equal((await call('POST', 'trash/restore', { id: entry.id })).data.name, 'Weg (wiederhergestellt)');
  assert.equal((await call('GET', 'projects/Weg%20(wiederhergestellt)/tasks')).data.tasks.length, 1);
});

test('ungültige Anfragen', async () => {
  assert.equal((await call('PUT', 'projects/P/tasks', 'kein json')).status, 400);
  assert.equal((await call('PUT', 'projects/P/tasks', [{ title: 'ohne id' }])).status, 400);
  assert.equal((await call('GET', 'projects/_papierkorb/tasks')).status, 400);
  assert.equal((await call('GET', 'unbekannt')).status, 404);
});

test('Anhänge: ablegen, lesen, zurückziehen, Unbenutztes löschen, keine fremden Pfade', async () => {
  const url = `http://127.0.0.1:${port}/api/projects/Anhang/attachments`;
  const add = async (name, body) => { const r = await fetch(`${url}?name=${encodeURIComponent(name)}`, { method: 'POST', body }); return { status: r.status, ...(await r.json()) }; };
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 1]);
  const one = await add('..\\..\\Foto: Schrank?.png', png);
  assert.match(one.file, /^Foto_ Schrank__[0-9a-f]{8}\.png$/);
  assert.deepEqual([one.name, one.size], ['Foto: Schrank?.png', 7]);
  assert.ok(fs.readFileSync(file('Anhang', 'anhaenge', one.file)).equals(png));
  const got = await fetch(`${url}/${encodeURIComponent(one.file)}`);
  assert.equal(got.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(png));
  const html = await add('x.html', '<script>');
  assert.equal((await fetch(`${url}/${html.file}`)).headers.get('content-type'), 'application/octet-stream');
  assert.equal((await add('leer.txt', '')).status, 400);
  for (const bad of ['..%2Ftasks.json', '..%5Ctasks.json', '.versteckt', 'C%3A']) assert.equal((await fetch(`${url}/${bad}`)).status, 404);

  await call('PUT', 'projects/Anhang/tasks', [{ ...A, attachments: [{ file: one.file, name: one.name, size: 7 }] }]);
  assert.equal((await call('DELETE', `projects/Anhang/attachments/${encodeURIComponent(one.file)}`)).data.ok, false);
  const old = await add('alt.txt', 'x');
  assert.equal((await call('GET', 'projects/Anhang/attachments')).data.unused, 0); // zu neu
  const past = new Date(Date.now() - 3 * 864e5);
  fs.utimesSync(file('Anhang', 'anhaenge', old.file), past, past);
  assert.equal((await call('DELETE', `projects/Anhang/attachments/${html.file}`)).data.ok, true);
  assert.deepEqual((await call('GET', 'projects/Anhang/attachments')).data.files.toSorted(), [old.file, one.file].toSorted());
});

test('Übersicht: alle Projekte ohne Notizen, beschädigte einzeln gemeldet, nichts wird geändert', async () => {
  await call('PUT', 'projects/Ueb/tasks', [{ ...A, notes: 'lang' }]);
  fs.mkdirSync(file('UebKaputt'), { recursive: true });
  fs.writeFileSync(file('UebKaputt', 'tasks.json'), '{kaputt');
  const before = fs.readdirSync(data, { recursive: true }).sort();
  const r = await call('GET', 'overview');
  assert.equal(r.status, 200);
  const good = r.data.find(p => p.name === 'Ueb');
  assert.deepEqual([good.tasks[0].title, good.tasks[0].notes], ['Prüfen', undefined]);
  const broken = r.data.find(p => p.name === 'UebKaputt');
  assert.deepEqual([broken.tasks, typeof broken.error], [[], 'string']);
  assert.equal(read('UebKaputt', 'tasks.json'), '{kaputt');
  assert.deepEqual(fs.readdirSync(data, { recursive: true }).sort(), before);
  fs.rmSync(file('UebKaputt'), { recursive: true });
});
