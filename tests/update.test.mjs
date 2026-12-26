// Updates per Knopf: erkennen, Unterschrift und Inhalt prüfen, „installieren“ (im DevHost nur eine Kopie neben den Daten)
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants, createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENT, child, cloud, pcWrite, server } from './fake-onedrive.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'update-'));
const own = generateKeyPairSync('rsa', { modulusLength: 2048 });
const foreign = generateKeyPairSync('rsa', { modulusLength: 2048 });
const program = Buffer.alloc(3_000_000, 'neu');

const manifest = (version, { key = own.privateKey, data = program, file = 'neu.bin' } = {}) => {
  const entry = { file, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  const payload = JSON.stringify({ version, notes: 'Neues', desktop: entry, android: entry });
  const signature = sign('sha256', Buffer.from(payload), { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }).toString('base64');
  return JSON.stringify({ payload, signature });
};

class Host {
  constructor(name, extra = []) { this.data = path.join(temp, name); this.port = 6100 + Math.floor(Math.random() * 1500); this.extra = extra; }
  async start() {
    fs.mkdirSync(this.data, { recursive: true });
    this.proc = spawn('dotnet', [path.join(root, 'desktop/DevHost/bin/Debug/net11.0/DevHost.dll'), '--port', String(this.port), '--data', this.data,
      '--update-test', own.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), ...this.extra], { stdio: 'ignore' });
    for (let i = 0; i < 75; i++) { try { await this.call('GET', '/api/health'); return this; } catch { await new Promise(r => setTimeout(r, 200)); } }
    throw new Error('DevHost startet nicht');
  }
  call = async (method, url, body) => (await fetch(`http://127.0.0.1:${this.port}${url}`, { method, body: body && JSON.stringify(body) })).json();
  // starten und warten, bis es fertig ist
  async run(action) {
    let s = await this.call('POST', `/api/update/${action}`);
    while (s.state !== 'idle') { await new Promise(r => setTimeout(r, 30)); s = await this.call('GET', '/api/update'); }
    return s;
  }
  get installed() { return `${this.data}_installiert`; }
}
let pc, phone;
const offer = (text, data = program) => {
  fs.mkdirSync(path.join(pc.data, '_updates'), { recursive: true });
  if (data) fs.writeFileSync(path.join(pc.data, '_updates/neu.bin'), data); else fs.rmSync(path.join(pc.data, '_updates/neu.bin'), { force: true });
  fs.writeFileSync(path.join(pc.data, '_updates/update.json'), text);
};

before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  pc = await new Host('pc').start();
  phone = await new Host('handy', ['--cloud', `http://127.0.0.1:${server.address().port}`]).start();
});
after(async () => {
  for (const h of [pc, phone]) { const done = new Promise(r => h.proc.once('exit', r)); h.proc.kill(); await done; }
  server.closeAllConnections();
  server.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

test('PC: nur Neueres wird gemeldet, dann geladen und eingespielt', async () => {
  const s = await pc.run('check');
  assert.deepEqual([s.version, s.error], [null, null]);
  offer(manifest(s.current));
  assert.equal((await pc.run('check')).version, null);
  offer(manifest('1.2.0'));
  assert.equal((await pc.run('check')).version, null);
  offer(manifest('99.0.0'), null); // angekündigt, aber OneDrive ist noch nicht so weit
  assert.equal((await pc.run('check')).version, null);
  offer(manifest('99.0.0'));
  const found = await pc.run('check');
  assert.deepEqual([found.version, found.notes], ['99.0.0', 'Neues']);
  assert.equal((await pc.run('install')).error, null);
  assert.ok(fs.readFileSync(pc.installed).equals(program));
  fs.rmSync(pc.installed);
});

test('PC: fremde Unterschrift, veränderte Datei und Pfade im Namen werden abgelehnt', async () => {
  offer(manifest('99.0.1', { key: foreign.privateKey }));
  assert.match((await pc.run('check')).error, /Unterschrift/);
  offer(manifest('99.0.1').replace('99.0.1', '99.0.2'));
  assert.match((await pc.run('check')).error, /Unterschrift/);
  offer(manifest('99.0.3', { file: '../neu.bin' }));
  assert.match((await pc.run('check')).error, /Dateiname/);
  offer(manifest('99.0.4', { data: Buffer.alloc(program.length, 'xyz') }), Buffer.alloc(program.length, 'alt'));
  assert.equal((await pc.run('check')).version, '99.0.4');
  assert.match((await pc.run('install')).error, /verändert/);
  assert.equal(fs.existsSync(pc.installed), false);
});

test('Der Ordner _updates ist kein Projekt', async () => {
  assert.deepEqual((await pc.call('GET', '/api/projects')).map(p => p.name).filter(n => n.startsWith('_')), []);
  assert.match((await pc.call('GET', '/api/projects/_updates/tasks')).error, /reserviert/);
});

test('Handy: über OneDrive, ohne Anmeldung nichts, _updates bleibt beim Abgleich unberührt', async () => {
  pcWrite('_updates', 'neu.bin', program);
  pcWrite('_updates', 'update.json', manifest('99.0.0'));
  assert.equal((await phone.run('check')).version, null);
  await phone.call('POST', '/api/sync/signin', { clientId: CLIENT });
  const url = new URL(fs.readFileSync(path.join(`${phone.data}_abgleich`, 'browser.txt'), 'utf8'));
  cloud.challenge = url.searchParams.get('code_challenge');
  await phone.call('GET', `/test/callback?code=gut&state=${url.searchParams.get('state')}`);
  await phone.call('GET', '/test/sync');
  assert.deepEqual(await phone.call('GET', '/api/projects'), []);
  assert.ok(child('root', '_updates'));
  assert.equal((await phone.run('check')).version, '99.0.0');
  assert.equal((await phone.run('install')).error, null);
  assert.ok(fs.readFileSync(phone.installed).equals(program));
  cloud.offline = true;
  assert.match((await phone.run('check')).error, /Keine Verbindung/);
  cloud.offline = false;
});
