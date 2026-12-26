// Nachgebauter Microsoft-Graph- und Anmeldedienst für die Tests des OneDrive-Abgleichs.
// Eigenständig: node tests/fake-onedrive.mjs <Port> – für die Debug-Version der Android-App (README, „Android-App testen“)
import { createHash } from 'node:crypto';
import http from 'node:http';

export const CLIENT = '11111111-2222-3333-4444-555555555555';
export const cloud = { offline: false, beforePut: null, puts: 0, challenge: '', refreshTokens: new Set() };
let items, nextId;
export const reset = () => { items = new Map([['root', { id: 'root', name: '', folder: {}, parent: null }]]); nextId = 1; Object.assign(cloud, { offline: false, beforePut: null, puts: 0 }); };
export const children = id => [...items.values()].filter(i => i.parent === id);
export const child = (id, name) => children(id).find(i => i.name.toLowerCase() === name.toLowerCase());
const add = (parent, name, content) => {
  const item = { id: `i${nextId++}`, name, parent, v: 1, ...(content === undefined ? { folder: {} } : { content }) };
  items.set(item.id, item);
  return item;
};
const view = i => ({ id: i.id, name: i.name, eTag: `"${i.id},${i.v}"`, cTag: `"c${i.id},${i.v}"`, ...(i.folder ? { folder: {} } : {}) });
const walk = path => path.split('/').reduce((at, name) => at && child(at.id, name), items.get('root'));
export const cloudFile = path => walk(path)?.content;
const folderFor = path => path.split('/').reduce((at, name) => child(at.id, name) || add(at.id, name), items.get('root'));
const sessions = new Map();
// so, als hätte der PC (OneDrive-Client) die Datei geschrieben
export const pcWrite = (project, name, value) => {
  const folder = folderFor(project);
  const text = typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value);
  const file = child(folder.id, name);
  if (file) { file.content = Buffer.from(text); file.v++; } else add(folder.id, name, Buffer.from(text));
};
export const cloudTasks = project => JSON.parse(child(child('root', project).id, 'tasks.json').content.toString());
export const cloudHistory = project => child(child('root', project).id, 'history.jsonl').content.toString().trim().split('\n').map(l => JSON.parse(l));

export const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (cloud.offline) return req.socket.destroy();
    if (p === '/oauth/authorize') { // meldet ohne Rückfrage an, wie ein schon angemeldeter Browser
      cloud.challenge = url.searchParams.get('code_challenge');
      const back = `${url.searchParams.get('redirect_uri')}?code=gut&state=${url.searchParams.get('state')}`;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<meta name="viewport" content="width=device-width"><a id="ok" style="font-size:40px" href="${back}">Anmelden</a>`);
    }
    if (p === '/oauth/token') {
      const f = new URLSearchParams(body.toString());
      const ok = f.get('client_id') === CLIENT && (f.get('grant_type') === 'refresh_token' ? cloud.refreshTokens.has(f.get('refresh_token'))
        : f.get('code') === 'gut' && createHash('sha256').update(f.get('code_verifier')).digest('base64url') === cloud.challenge);
      if (!ok) return send(400, { error: 'invalid_grant', error_description: 'abgelaufen' });
      const refresh = `r${Math.random()}`;
      cloud.refreshTokens.add(refresh);
      return send(200, { access_token: 'zugang', expires_in: 121, refresh_token: refresh }); // läuft praktisch sofort ab
    }
    if (p.startsWith('/hochladen/')) { // Teile einer großen Datei, ohne Anmeldung
      const session = sessions.get(p.slice(11));
      const [, start, end, total] = (req.headers['content-range'] || '').match(/^bytes (\d+)-(\d+)\/(\d+)$/).map(Number);
      const last = end + 1 === total;
      if (req.headers.authorization || start !== session.data.length || body.length !== end - start + 1 || (!last && body.length % 327680)) return send(400, { error: { message: 'Teil passt nicht' } });
      session.data = Buffer.concat([session.data, body]);
      cloud.puts++; cloud.parts = (cloud.parts || 0) + 1;
      return last ? send(201, view(add(folderFor(session.folder).id, session.name, session.data))) : send(202, {});
    }
    if (req.headers.authorization !== 'Bearer zugang') return send(401, {});
    const put = (existing, create) => {
      cloud.puts++;
      const hook = cloud.beforePut; cloud.beforePut = null;
      if (hook) { hook(); existing = existing && items.get(existing.id); }
      if (existing) {
        if (!create && req.headers['if-match'] !== view(existing).eTag) return send(412, { error: { message: 'eTag' } });
        if (create) return send(409, { error: { message: 'nameAlreadyExists' } });
        existing.content = body; existing.v++;
        return send(200, view(existing));
      }
      return null;
    };
    let m;
    if ((m = p.match(/^\/v1\.0\/me\/drive\/special\/approot:\/(.+)\/([^/]+):\/content$/)) && req.method === 'PUT') {
      const find = () => walk(`${m[1]}/${m[2]}`);
      const hook = cloud.beforePut; cloud.beforePut = null; if (hook) hook();
      if (find()) return put(find(), true);
      cloud.puts++;
      return send(201, view(add(folderFor(m[1]).id, m[2], body)));
    }
    if ((m = p.match(/^\/v1\.0\/me\/drive\/special\/approot:\/(.+)\/([^/]+):\/createUploadSession$/))) {
      if (walk(`${m[1]}/${m[2]}`)) return send(409, {});
      const id = String(sessions.size + 1);
      sessions.set(id, { folder: m[1], name: m[2], data: Buffer.alloc(0) });
      return send(200, { uploadUrl: `http://${req.headers.host}/hochladen/${id}` });
    }
    if ((m = p.match(/^\/v1\.0\/me\/drive\/special\/approot:\/([^:]+)$/)) && req.method === 'GET') {
      const item = walk(m[1]);
      return item ? send(200, view(item)) : send(404, { error: { message: 'itemNotFound' } });
    }
    if ((m = p.match(/^\/v1\.0\/me\/drive\/(?:special\/approot|items\/([^/]+))\/children$/))) {
      const parent = m[1] || 'root';
      if (!items.has(parent)) return send(404, {});
      if (req.method === 'POST') return send(201, view(add(parent, JSON.parse(body).name)));
      // seitenweise, damit auch @odata.nextLink geprüft ist
      const all = children(parent), skip = Number(url.searchParams.get('skip') || 0);
      const next = new URL(url); next.searchParams.set('skip', skip + 2);
      return send(200, { value: all.slice(skip, skip + 2).map(view), ...(all.length > skip + 2 ? { '@odata.nextLink': `http://127.0.0.1:${server.address().port}${next.pathname}${next.search}` } : {}) });
    }
    if ((m = p.match(/^\/v1\.0\/me\/drive\/items\/([^/]+)(\/content)?$/))) {
      const item = items.get(m[1]);
      if (!item) return send(404, {});
      if (req.method === 'GET') { res.writeHead(200); return res.end(item.content); }
      if (req.method === 'PUT') return put(item, false);
      if (req.method === 'PATCH') { const b = JSON.parse(body); item.parent = b.parentReference.id; item.name = b.name; item.v++; return send(200, view(item)); }
    }
    send(404, { error: { message: `unbekannt: ${req.method} ${p}` } });
  });
});

reset();
if (process.argv[1]?.endsWith('fake-onedrive.mjs')) {
  server.on('request', (req, res) => res.on('finish', () => console.log(req.method, decodeURIComponent(req.url.split('?')[0]), res.statusCode)));
  pcWrite('Vom PC', 'tasks.json', [{ id: 'pc-1', title: 'Am PC angelegt', status: 'In Arbeit', progress: 20, startDate: '2026-12-21', endDate: '2027-01-08', group: 'Montage', dependsOn: [] }]);
  server.listen(Number(process.argv[2] || 3500), '127.0.0.1');
}
