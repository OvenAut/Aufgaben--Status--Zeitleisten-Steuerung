// Abgleich mit OneDrive gegen einen nachgebauten Microsoft-Graph- und Anmeldedienst
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENT, cloud, cloudFile, reset, child, children, pcWrite, cloudTasks, cloudHistory, server } from './fake-onedrive.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));

// ---------- "Handys" ----------
class Phone {
  constructor(name) { this.name = name; this.port = 4500 + Math.floor(Math.random() * 1500); this.data = path.join(temp, name); }
  async start() {
    this.proc = spawn('dotnet', [path.join(root, 'desktop/DevHost/bin/Debug/net11.0/DevHost.dll'), '--port', String(this.port), '--data', this.data, '--cloud', `http://127.0.0.1:${server.address().port}`], { stdio: 'ignore' });
    for (let i = 0; i < 75; i++) { try { await this.call('GET', '/api/health'); return this; } catch { await new Promise(r => setTimeout(r, 200)); } }
    throw new Error('DevHost startet nicht');
  }
  async call(method, url, body) {
    const res = await fetch(`http://127.0.0.1:${this.port}${url}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  }
  async signIn(code = 'gut') {
    const r = await this.call('POST', '/api/sync/signin', { clientId: CLIENT });
    assert.equal(r.status, 200);
    const url = new URL(fs.readFileSync(path.join(`${this.data}_abgleich`, 'browser.txt'), 'utf8'));
    cloud.challenge = url.searchParams.get('code_challenge');
    await this.call('GET', `/test/callback?code=${code}&state=${url.searchParams.get('state')}`);
    return (await this.call('GET', '/api/sync')).data;
  }
  sync = async () => (await this.call('GET', '/test/sync')).data;
  tasks = async p => (await this.call('GET', `/api/projects/${encodeURIComponent(p)}/tasks`)).data.tasks;
  save = (p, tasks) => this.call('PUT', `/api/projects/${encodeURIComponent(p)}/tasks`, tasks);
  // eine Aufgabe ändern wie in der Oberfläche
  async change(p, id, fields) {
    const list = await this.tasks(p);
    Object.assign(list.find(t => t.id === id), fields);
    return this.save(p, list);
  }
  projects = async () => (await this.call('GET', '/api/projects')).data.map(x => x.name);
}
const T = (id, extra = {}) => ({ id, title: `Aufgabe ${id}`, status: 'Offen', progress: 0, ...extra });
const ids = list => list.map(t => t.id);
let a, b;

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  a = await new Phone('a').start();
  b = await new Phone('b').start();
});
after(async () => {
  for (const p of [a, b]) { const done = new Promise(r => p.proc.once('exit', r)); p.proc.kill(); await done; }
  server.closeAllConnections();
  server.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

test('Anmeldung: falsche ID, fremde Antwort und falscher Code werden abgelehnt', async () => {
  assert.equal((await a.call('POST', '/api/sync/signin', { clientId: 'quatsch' })).status, 400);
  await a.call('GET', '/test/callback?code=gut&state=untergeschoben');
  assert.equal((await a.call('GET', '/api/sync')).data.signedIn, false);
  assert.equal((await a.signIn('schlecht')).signedIn, false);
  const status = await a.signIn();
  assert.deepEqual([status.signedIn, status.error], [true, null]);
  assert.ok(status.lastSync);
});

test('Projekt vom PC kommt aufs Handy, ohne Demodaten und ohne leeres Projekt hochzuladen', async () => {
  assert.equal((await a.call('GET', '/api/projects/Hauptprojekt/tasks')).data.firstStart, false);
  await a.save('Hauptprojekt', []);
  await a.sync();
  assert.equal(child('root', 'Hauptprojekt'), undefined);
  pcWrite('Hauptprojekt', 'tasks.json', [T('1'), T('2'), T('3')]);
  pcWrite('Hauptprojekt', 'history.jsonl', '{"ts":"2026-01-01T08:00:00.000Z","taskId":"1","action":"erstellt"}\n');
  pcWrite('Linie 2 – Süd', 'tasks.json', [T('x')]);
  await a.sync();
  await b.signIn();
  assert.deepEqual(ids(await a.tasks('Hauptprojekt')), ['1', '2', '3']);
  assert.deepEqual(ids(await b.tasks('Linie 2 – Süd')), ['x']);
  assert.equal((await b.call('GET', '/api/projects/Hauptprojekt/history')).data.length, 1);
});

test('Änderungen beider Seiten kommen zusammen, auch im Protokoll; danach ist Ruhe', async () => {
  await a.change('Hauptprojekt', '1', { progress: 50 });
  await b.change('Hauptprojekt', '1', { notes: 'vom zweiten Gerät' });
  await b.change('Hauptprojekt', '2', { status: 'Erledigt' });
  await a.sync(); await b.sync(); await a.sync();
  for (const list of [await a.tasks('Hauptprojekt'), await b.tasks('Hauptprojekt'), cloudTasks('Hauptprojekt')]) {
    assert.deepEqual([list[0].progress, list[0].notes, list[1].status], [50, 'vom zweiten Gerät', 'Erledigt']);
    assert.ok(list[1].doneAt);
  }
  const history = cloudHistory('Hauptprojekt');
  assert.equal(history.length, 4);
  assert.deepEqual(history.map(h => h.ts), history.map(h => h.ts).toSorted());
  assert.deepEqual((await a.call('GET', '/api/projects/Hauptprojekt/history')).data, history);
  const count = cloud.puts;
  await a.sync(); await b.sync();
  assert.equal(cloud.puts, count);
});

test('dasselbe Feld auf beiden Seiten: die spätere Änderung gilt', async () => {
  await a.change('Hauptprojekt', '3', { title: 'früher' });
  await new Promise(r => setTimeout(r, 20));
  await b.change('Hauptprojekt', '3', { title: 'später' });
  await b.sync(); await a.sync(); await b.sync();
  assert.deepEqual([(await a.tasks('Hauptprojekt'))[2].title, (await b.tasks('Hauptprojekt'))[2].title], ['später', 'später']);
});

test('PC speichert genau während des Hochladens: nichts geht verloren', async () => {
  await a.change('Hauptprojekt', '1', { progress: 60 });
  cloud.beforePut = () => pcWrite('Hauptprojekt', 'tasks.json', [...cloudTasks('Hauptprojekt'), T('pc')]);
  assert.equal((await a.sync()).error, null);
  assert.ok(ids(cloudTasks('Hauptprojekt')).includes('pc'));
  assert.equal(cloudTasks('Hauptprojekt')[0].progress, 60);
  assert.ok(ids(await a.tasks('Hauptprojekt')).includes('pc'));
});

test('Aufgabe löschen wirkt überall, außer sie wurde woanders geändert', async () => {
  await b.sync();
  await a.save('Hauptprojekt', (await a.tasks('Hauptprojekt')).filter(t => !['pc', '2'].includes(t.id)));
  await b.change('Hauptprojekt', '2', { notes: 'noch wichtig' });
  await a.sync(); await b.sync(); await a.sync();
  for (const p of [a, b]) assert.deepEqual(ids(await p.tasks('Hauptprojekt')).toSorted(), ['1', '2', '3']);
});

test('ohne Netz weiterarbeiten, später nachholen', async () => {
  cloud.offline = true;
  await a.change('Hauptprojekt', '1', { progress: 77 });
  assert.match((await a.sync()).error, /Keine Verbindung/);
  cloud.offline = false;
  assert.equal((await a.sync()).error, null);
  assert.equal(cloudTasks('Hauptprojekt')[0].progress, 77);
});

test('Anhänge: hochladen, erst beim Ansehen holen, geänderte Datei neu holen, beide Seiten hängen an', async () => {
  const P = 'Hauptprojekt';
  const raw = (phone, method, url, body) => fetch(`http://127.0.0.1:${phone.port}/api/projects/${P}/attachments${url}`, { method, body });
  const attach = async (phone, name, content) => (await raw(phone, 'POST', `?name=${encodeURIComponent(name)}`, content)).json();
  const files = async phone => (await phone.call('GET', `/api/projects/${P}/attachments`)).data.files;
  const big = Buffer.alloc(6_000_000, 'abcdefg'), small = Buffer.from('klein');

  const x = await attach(a, 'Schaltplan Süd #1 100%.pdf', big);
  const orphan = await attach(a, 'nie gespeichert.txt', small);
  await a.change(P, '1', { attachments: [x] });
  assert.equal((await a.sync()).error, null);
  assert.ok(cloudFile(`${P}/anhaenge/${x.file}`).equals(big));
  assert.equal(cloud.parts, 3);
  assert.equal(cloudFile(`${P}/anhaenge/${orphan.file}`), undefined);

  await b.sync();
  assert.deepEqual((await b.tasks(P)).find(t => t.id === '1').attachments, [x]);
  assert.deepEqual(await files(b), []);
  assert.equal((await raw(b, 'GET', `/${encodeURIComponent(x.file)}`)).status, 404);
  assert.equal((await raw(b, 'GET', `/${encodeURIComponent(x.file)}/load`)).status, 200);
  assert.ok(Buffer.from(await (await raw(b, 'GET', `/${encodeURIComponent(x.file)}`)).arrayBuffer()).equals(big));
  assert.equal((await raw(b, 'GET', '/fehlt.pdf/load')).status, 404);

  // beide hängen gleichzeitig etwas an, einer entfernt das alte
  const y = await attach(a, 'y.txt', small), z = await attach(b, 'z.txt', small);
  await a.change(P, '1', { attachments: [x, y] });
  await b.change(P, '1', { attachments: [z] });
  await a.sync(); await b.sync(); await a.sync();
  for (const p of [a, b]) assert.deepEqual((await p.tasks(P)).find(t => t.id === '1').attachments.map(i => i.name).toSorted(), ['y.txt', 'z.txt']);
  assert.ok(cloudFile(`${P}/anhaenge/${x.file}`)); // Datei bleibt für Rückgängig und Sicherungen
  assert.ok(cloudFile(`${P}/anhaenge/${z.file}`));

  // am PC bearbeitet
  pcWrite(`${P}/anhaenge`, y.file, Buffer.from('neu'));
  await a.sync();
  assert.equal((await files(a)).includes(y.file), false);
  await raw(a, 'GET', `/${y.file}/load`);
  assert.equal(await (await raw(a, 'GET', `/${y.file}`)).text(), 'neu');
  const count = cloud.puts;
  await a.sync(); await b.sync();
  assert.equal(cloud.puts, count);
});

test('Projekt löschen: Handy → OneDrive-Papierkorb → anderes Gerät; Wiederholtes wird nicht verschoben', async () => {
  await a.call('DELETE', `/api/projects/${encodeURIComponent('Linie 2 – Süd')}`);
  await a.sync();
  assert.equal(child('root', 'Linie 2 – Süd'), undefined);
  assert.match(children(child('root', '_papierkorb').id)[0].name, /^Linie 2 – Süd_\d{4}(-\d\d){5}$/);
  await b.sync();
  assert.deepEqual(await b.projects(), ['Hauptprojekt']);
  assert.equal((await b.call('GET', '/api/trash')).data[0].tasks, 1);
});

test('beschädigte Datei in OneDrive wird nicht überschrieben und hält andere Projekte nicht auf', async () => {
  await a.save('Neu', [T('n')]);
  const good = JSON.stringify(cloudTasks('Hauptprojekt'));
  pcWrite('Hauptprojekt', 'tasks.json', '[{"id":');
  await a.change('Hauptprojekt', '1', { progress: 80 });
  assert.match((await a.sync()).error, /Hauptprojekt.*beschädigt/);
  assert.equal(child(child('root', 'Hauptprojekt').id, 'tasks.json').content.toString(), '[{"id":');
  assert.deepEqual(ids(cloudTasks('Neu')), ['n']);
  pcWrite('Hauptprojekt', 'tasks.json', good);
  await a.sync();
  assert.equal(cloudTasks('Hauptprojekt')[0].progress, 80);
});

test('App-Ordner plötzlich leer: am Gerät wird nichts gelöscht, alles kommt wieder hoch', async () => {
  reset();
  await a.sync();
  assert.deepEqual((await a.projects()).toSorted(), ['Hauptprojekt', 'Neu']);
  assert.equal(cloudTasks('Hauptprojekt').length, 3);
});

test('abgelaufene Anmeldung meldet sich, Daten bleiben', async () => {
  cloud.refreshTokens.clear();
  await new Promise(r => setTimeout(r, 1200)); // das letzte Zugangstoken ist noch 1 s gültig
  const status = await b.sync();
  assert.equal(status.signedIn, false);
  assert.match(status.error, /neu anmelden/);
  assert.equal((await b.tasks('Hauptprojekt')).length, 3);
});

test('Konfliktkopie des OneDrive-Clients wird am PC eingearbeitet und aufgehoben', async () => {
  const dir = path.join(a.data, 'PC');
  await a.save('PC', [T('1'), T('2')]);
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'tasks.json'), 'utf8'));
  list[1].notes = 'neuer'; list[1].updatedAt = '2099-01-01T00:00:00.000Z';
  fs.writeFileSync(path.join(dir, 'tasks-BUERO.json'), JSON.stringify([...list, T('3')]));
  const got = await a.tasks('PC');
  assert.deepEqual([ids(got), got[1].notes], [['1', '2', '3'], 'neuer']);
  assert.equal(fs.existsSync(path.join(dir, 'tasks-BUERO.json')), false);
  assert.ok(fs.readdirSync(path.join(dir, 'backups')).some(n => n.endsWith('_konflikt.json')));
});
