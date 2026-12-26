// Speichern: Abgleich mit dem Programm (Revision, Zusammenführen, Wiederholen), Rückgängig,
// Sicherungen & Papierkorb.
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

// vom Programm vergebene Zeitstempel – keine inhaltliche Änderung
const SERVER_STAMP_FIELDS = ['createdAt', 'updatedAt', 'statusChangedAt', 'doneAt', 'blockedSince', 'prevStatus'];
const UNSAVED_KEY = `${STORAGE_KEY}_unsaved`;
const RETRY_MAX_MS = 30000;

let serverSaveInFlight = false;   // Namen werden auch von MainWindow.xaml.cs abgefragt (Schließen abwarten)
let serverSavePending = false;
let serverPendingReason = '';
let serverOnline = null;
let serverRevision = '';          // gespeicherter Stand, auf dem die Oberfläche aufbaut …
let serverBaseTasks = [];         // … und dessen Aufgaben (für das Zusammenführen)
let retryTimer = null;
let retryDelay = 2000;
let dataBlocked = false;          // tasks.json beschädigt: nichts speichern, bis ein Stand gewählt ist
let blockedCache = null;          // letzter bekannter Stand aus dem Zwischenspeicher

const cloneTasks = list => JSON.parse(JSON.stringify(list));

function apiUrl(resource, params) {
  const query = params ? `?${new URLSearchParams(params)}` : '';
  return `/api/projects/${encodeURIComponent(currentWorkspace.projectName)}/${resource}${query}`;
}

function readStored(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; }
}

function writeStored(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
}

// -------------------------------------------------------------
// ZUSAMMENFÜHREN zweier Stände mit gemeinsamer Grundlage
// -------------------------------------------------------------
function sameContent(a, b) {
  const norm = v => JSON.stringify(v ?? '');
  return norm(a) === norm(b);
}

function changedFields(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(f => !SERVER_STAMP_FIELDS.includes(f) && !sameContent(before[f], after[f]));
}

// Anhänge einzeln: hängen beide Seiten etwas an, bleibt beides
function mergeAttachments(base = [], mine = [], theirs = []) {
  const has = (list, a) => list.some(x => x.file === a.file);
  const list = [...theirs.filter(a => has(mine, a) || !has(base, a)), ...mine.filter(a => !has(theirs, a) && !has(base, a))];
  return list.length ? list : undefined;
}

// Je Aufgabe und Feld gewinnt die Seite, die etwas geändert hat; haben beide dasselbe Feld
// verschieden geändert, gilt der eigene Stand (und wird in conflicts gemeldet).
function mergeTasks(base, mine, theirs) {
  const byId = list => new Map(list.map(t => [t.id, t]));
  const baseMap = byId(base), mineMap = byId(mine), theirMap = byId(theirs);
  const conflicts = [];

  const mergeOne = id => {
    const b = baseMap.get(id), m = mineMap.get(id), t = theirMap.get(id);
    if (m && t) {
      const out = { ...t };
      changedFields(b || {}, m).forEach(f => {
        if (f === 'attachments') {
          const list = mergeAttachments((b || {})[f], m[f], t[f]);
          if (list) out[f] = list; else delete out[f];
          return;
        }
        const theirChange = !sameContent((b || {})[f], t[f]);
        if (theirChange && !sameContent(m[f], t[f])) conflicts.push({ title: m.title, field: f });
        if (m[f] === undefined) delete out[f]; else out[f] = m[f];
      });
      return out;
    }
    // auf einer Seite gelöscht: nur übernehmen, wenn die andere Seite nichts daran geändert hat
    const left = m || t;
    return b && !changedFields(b, left).length ? null : left;
  };

  const ids = [...mine.map(t => t.id), ...theirs.map(t => t.id).filter(id => !mineMap.has(id))];
  return { tasks: ids.map(mergeOne).filter(Boolean), conflicts };
}

function sameTaskLists(a, b) {
  return a.length === b.length && a.every((t, i) => t.id === b[i].id && !changedFields(t, b[i]).length);
}

function mergeMessage(prefix, conflicts) {
  if (!conflicts.length) return prefix;
  const titles = [...new Set(conflicts.map(c => `„${c.title}“`))];
  return `${prefix} Bei ${titles.slice(0, 3).join(', ')}${titles.length > 3 ? ' …' : ''} gilt deine Fassung.`;
}

// -------------------------------------------------------------
// LADEN
// -------------------------------------------------------------
function adoptServerState(data) {
  serverRevision = data.revision || '';
  serverBaseTasks = cloneTasks(data.tasks || []);
}

async function loadTasksFromServer() {
  let data;
  try {
    const res = await fetch(apiUrl('tasks'), { cache: 'no-store' });
    data = await res.json();
    if (data.code === 'damaged') {
      tasks = [];
      blockSaving(readStored(UNSAVED_KEY)?.tasks || readStored(STORAGE_KEY));
      return;
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  } catch (e) {
    // gesperrt oder nicht erreichbar: mit dem letzten bekannten Stand weiterarbeiten, später abgleichen
    const unsaved = readStored(UNSAVED_KEY);
    const cached = readStored(STORAGE_KEY) || [];
    serverRevision = 'unbekannt';
    serverBaseTasks = cloneTasks(unsaved ? unsaved.base : cached);
    tasks = (unsaved ? unsaved.tasks : cached).map(normalizeTask);
    resetUndo();
    setServerStatus(false);
    scheduleRetry();
    showToast('Gespeicherte Daten nicht erreichbar – letzter bekannter Stand geladen', 'error', { duration: 6000 });
    return;
  }

  setServerStatus(true);
  adoptServerState(data);
  const unsaved = readStored(UNSAVED_KEY);
  if (!data.exists && !(unsaved && unsaved.revision === '')) {
    // neues Projekt startet leer – nur beim allerersten Start bekommt das Hauptprojekt Demodaten
    tasks = data.firstStart && currentWorkspace.projectName === DEFAULT_SERVER_PROJECT ? buildDefaultTasks().map(normalizeTask) : [];
    resetUndo();
    saveTasks();
    return;
  }

  tasks = data.tasks.map(normalizeTask);
  dropDanglingDeps();
  resetUndo();
  if (!unsaved) return;

  // Beim letzten Mal konnte nicht gespeichert werden – jetzt nachholen
  const merged = mergeTasks(unsaved.base, unsaved.tasks, data.tasks);
  if (sameTaskLists(merged.tasks, data.tasks)) {
    clearUnsaved();
    return;
  }
  tasks = merged.tasks.map(normalizeTask);
  dropDanglingDeps();
  saveTasks();
  showToast(mergeMessage('Noch nicht gespeicherte Änderungen wurden übernommen.', merged.conflicts), 'success', { duration: 8000 });
}

function clearUnsaved() {
  try { localStorage.removeItem(UNSAVED_KEY); } catch (e) {}
}

// Beim Zurückkehren ins Fenster: hat ein anderes Fenster / ein anderer Rechner etwas gespeichert?
async function refreshFromServer() {
  const busy = () => !SERVER_MODE || dataBlocked || projectDeleted || serverSaveInFlight || serverSavePending || retryTimer ||
    linkingPredecessorId || draggedTaskId || draggedLeftTaskId || isGanttDragging() || isAnyModalOpen();
  if (busy()) return;
  const before = undoBaseline;
  try {
    const res = await fetch(apiUrl('tasks'), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (busy() || before !== undoBaseline || !data.exists || data.revision === serverRevision) return;
    adoptServerState(data);
    tasks = data.tasks.map(normalizeTask);
    dropDanglingDeps();
    resetUndo();
    writeStored(STORAGE_KEY, tasks);
    render();
    showToast('Neuerer gespeicherter Stand geladen', 'info');
  } catch (e) {}
}

// -------------------------------------------------------------
// SPEICHERN
// -------------------------------------------------------------
// reason: 'import' / 'reset' – das Protokoll vermerkt dann "importiert" statt einzelner Feldänderungen
function saveTasks(reason) {
  if (dataBlocked) {
    showToast('Nicht gespeichert: erst unter „Sicherungen & Papierkorb“ einen Stand wählen', 'error', { duration: 6000 });
    return;
  }
  recordUndo();
  persistTasks(reason);
}

function persistTasks(reason) {
  const stored = writeStored(STORAGE_KEY, tasks);
  if (!SERVER_MODE) {
    if (!stored) showToast('Speicherfehler im Browser', 'error');
    return;
  }
  // bleibt liegen, bis das Programm die Speicherung bestätigt hat
  writeStored(UNSAVED_KEY, { revision: serverRevision, base: serverBaseTasks, tasks });
  pushTasksToServer(reason);
}

async function pushTasksToServer(reason = '') {
  if (projectDeleted || dataBlocked) return;
  if (serverSaveInFlight) {
    serverSavePending = true;
    serverPendingReason = reason || serverPendingReason;
    return;
  }
  serverSaveInFlight = true;
  clearTimeout(retryTimer);
  retryTimer = null;
  try {
    const body = JSON.stringify(tasks);
    const res = await fetch(apiUrl('tasks', { rev: serverRevision, ...(reason ? { reason } : {}) }), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: body.length < 60000
    });
    const data = await res.json().catch(() => ({}));
    if (data.code === 'conflict') {
      const merged = mergeTasks(serverBaseTasks, tasks, data.tasks);
      adoptServerState(data);
      tasks = merged.tasks.map(normalizeTask);
      dropDanglingDeps();
      resetUndo(); // Rückgängig würde sonst die fremden Änderungen mit zurücknehmen
      render();
      showToast(mergeMessage('Der Stand wurde inzwischen woanders geändert – beide Fassungen sind zusammengeführt.', merged.conflicts), 'info', { duration: 8000 });
      serverSavePending = true;
      return;
    }
    if (data.code === 'damaged') {
      blockSaving(cloneTasks(tasks));
      return;
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    adoptServerState(data);
    const byId = new Map(data.tasks.map(t => [t.id, t]));
    tasks.forEach(t => {
      const s = byId.get(t.id);
      if (s) SERVER_STAMP_FIELDS.forEach(f => { if (s[f] !== undefined) t[f] = s[f]; });
    });
    undoBaseline = JSON.stringify(tasks);
    writeStored(STORAGE_KEY, tasks);
    if (!serverSavePending) clearUnsaved();
    retryDelay = 2000;
    setServerStatus(true);
  } catch (e) {
    if (serverOnline !== false) showToast(`Speichern gerade nicht möglich (${e.message}) – wird automatisch wiederholt`, 'error', { duration: 6000 });
    setServerStatus(false);
    if (reason) serverPendingReason = reason;
    scheduleRetry();
  } finally {
    serverSaveInFlight = false;
    if (serverSavePending) {
      const pendingReason = serverPendingReason;
      serverSavePending = false;
      serverPendingReason = '';
      persistTasks(pendingReason);
    }
  }
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    const reason = serverPendingReason;
    serverPendingReason = '';
    persistTasks(reason);
  }, retryDelay);
  retryDelay = Math.min(RETRY_MAX_MS, retryDelay * 2);
}

function setServerStatus(online) {
  serverOnline = online;
  const badge = document.getElementById('workspaceBadge');
  if (!badge) return;
  badge.classList.toggle('hidden', online); // nur bei Problemen sichtbar
  badge.title = 'Die Datendatei ist gerade nicht erreichbar. Änderungen werden zwischengespeichert und automatisch nachgeholt.';
}

// -------------------------------------------------------------
// RÜCKGÄNGIG / WIEDERHOLEN (Strg+Z / Strg+Y)
// -------------------------------------------------------------
const UNDO_LIMIT = 50;
let undoStack = [];
let redoStack = [];
let undoBaseline = '[]'; // Stand nach der letzten Speicherung

function resetUndo() {
  undoStack = [];
  redoStack = [];
  undoBaseline = JSON.stringify(tasks);
  updateUndoButtons();
}

function recordUndo() {
  const current = JSON.stringify(tasks);
  if (current === undoBaseline) return;
  undoStack.push(undoBaseline);
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  redoStack = [];
  undoBaseline = current;
  updateUndoButtons();
}

function stepHistory(from, to, message) {
  if (!from.length || dataBlocked) return false;
  to.push(undoBaseline);
  undoBaseline = from.pop();
  tasks = JSON.parse(undoBaseline);
  updateUndoButtons();
  persistTasks();
  render();
  showToast(message);
  return true;
}

function undo() {
  if (!stepHistory(undoStack, redoStack, 'Rückgängig gemacht')) showToast('Nichts rückgängig zu machen', 'info');
}

function redo() {
  if (!stepHistory(redoStack, undoStack, 'Wiederholt')) showToast('Nichts zu wiederholen', 'info');
}

// Optionen für showToast: "Rückgängig" für genau die gerade gespeicherte Änderung
function undoOption() {
  const mark = undoStack[undoStack.length - 1];
  const depth = undoStack.length;
  return {
    duration: 8000,
    actionLabel: 'Rückgängig',
    actionIcon: 'undo-2',
    onAction: () => {
      if (undoStack.length === depth && undoStack[depth - 1] === mark) undo();
      else showToast('Inzwischen wurde etwas anderes geändert – bitte Strg+Z verwenden', 'info', { duration: 5000 });
    }
  };
}

function updateUndoButtons() {
  const u = document.getElementById('btnUndo');
  const r = document.getElementById('btnRedo');
  if (u) u.disabled = !undoStack.length;
  if (r) r.disabled = !redoStack.length;
}

function isAnyModalOpen() {
  return !!document.querySelector('[id$="Modal"]:not(.hidden)');
}

function initStorage() {
  document.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || isTypingTarget(e.target) || isAnyModalOpen() || isGanttDragging() || currentView === 'projects') return;
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  });
  window.addEventListener('focus', refreshFromServer);
  window.addEventListener('focus', refreshProjects);
  updateUndoButtons();
}

// -------------------------------------------------------------
// SICHERUNGEN & PAPIERKORB
// -------------------------------------------------------------
function blockSaving(cache) {
  dataBlocked = true;
  clearTimeout(retryTimer);
  retryTimer = null;
  blockedCache = Array.isArray(cache) && cache.length ? cache : null;
  openBackupModal();
}

function describeBackup(name) {
  const m = name.match(/^tasks_(\d{4}-\d{2}-\d{2})(?:_(\d{2})-(\d{2})-\d{2}(?:-\d+)?_(\w+))?\.json$/);
  if (!m) return name;
  if (!m[2]) return `${formatDate(m[1])} · Stand vom Tagesbeginn`;
  const label = { vorher: 'vor Import / Wiederherstellen', defekt: 'beschädigte Datei' }[m[4]] || m[4];
  return `${formatDate(m[1])}, ${m[2]}:${m[3]} Uhr · ${label}`;
}

async function openBackupModal() {
  document.getElementById('dropdownMenu').classList.add('hidden');
  document.getElementById('backupModal').classList.remove('hidden');
  document.getElementById('backupDamaged').classList.toggle('hidden', !dataBlocked);
  const get = async url => {
    try { const res = await fetch(url, { cache: 'no-store' }); return res.ok ? await res.json() : []; } catch (e) { return []; }
  };
  if (!IS_MOBILE_APP) renderUnusedAttachments();
  const [backups, trash] = await Promise.all([get(apiUrl('backups')), get('/api/trash')]);

  if (dataBlocked) {
    const others = (await get('/api/projects')).filter(p => p.name !== currentWorkspace.projectName);
    document.getElementById('backupOtherProjects').innerHTML = others.length
      ? `Anderes Projekt öffnen: ${others.map(p => `<a class="underline" href="?projekt=${encodeURIComponent(p.name)}">${escapeHTML(p.name)}</a>`).join(' · ')}` : '';
  }

  const row = (text, count, attr) => `
    <div class="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800">
      <span class="min-w-0 truncate">${text} <span class="text-slate-400 dark:text-slate-500">${count === null ? 'nicht lesbar' : `${count} Aufgabe${count === 1 ? '' : 'n'}`}</span></span>
      ${count === null && !attr.startsWith('data-trash') ? '' : `<button type="button" ${attr} class="flex-shrink-0 px-2.5 py-1 rounded-lg bg-accent hover:bg-accent-hover text-on-accent font-medium transition">Wiederherstellen</button>`}
    </div>`;
  const empty = text => `<p class="text-slate-400 dark:text-slate-500">${text}</p>`;

  const list = document.getElementById('backupList');
  list.innerHTML = (blockedCache && dataBlocked ? row('<b>Letzter bekannter Stand</b>', blockedCache.length, 'data-cache') : '') +
    backups.map(b => row(escapeHTML(describeBackup(b.name)), b.tasks, `data-backup="${escapeHTML(b.name)}"`)).join('') ||
    empty('Noch keine Sicherungen. Täglich wird vor der ersten Änderung automatisch eine angelegt.');
  document.getElementById('trashList').innerHTML = trash.map(t =>
    row(`<b>${escapeHTML(t.name)}</b>${t.deletedAt ? ` · gelöscht ${new Date(t.deletedAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}` : ''}`, t.tasks, `data-trash="${escapeHTML(t.id)}"`)).join('') ||
    empty('Der Papierkorb ist leer.');

  list.querySelectorAll('[data-cache]').forEach(b => { b.onclick = () => restoreTasks({ tasks: blockedCache }); });
  list.querySelectorAll('[data-backup]').forEach(b => { b.onclick = () => restoreTasks({ name: b.dataset.backup }); });
  document.querySelectorAll('#trashList [data-trash]').forEach(b => { b.onclick = () => restoreTrashedProject(b.dataset.trash); });
}

function closeBackupModal() {
  if (dataBlocked) return; // erst einen Stand wählen, sonst ginge jede Eingabe verloren
  document.getElementById('backupModal').classList.add('hidden');
}

async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function restoreTasks(source) {
  if (serverSaveInFlight || serverSavePending || retryTimer) {
    showToast('Es wird gerade noch gespeichert – bitte gleich noch einmal versuchen', 'error');
    return;
  }
  try {
    const data = await postJson(apiUrl('restore'), source);
    const wasBlocked = dataBlocked;
    dataBlocked = false;
    adoptServerState(data);
    tasks = data.tasks.map(normalizeTask);
    dropDanglingDeps();
    clearUnsaved();
    writeStored(STORAGE_KEY, tasks);
    if (wasBlocked) resetUndo(); else recordUndo();
    setServerStatus(true);
    closeBackupModal();
    render();
    showToast(`Wiederhergestellt: ${tasks.length} Aufgabe(n)`, 'success', wasBlocked ? {} : undoOption());
  } catch (e) {
    showToast(`Wiederherstellen fehlgeschlagen: ${e.message}`, 'error', { duration: 6000 });
  }
}

function startEmptyAfterDamage() {
  if (confirm('Dieses Projekt ohne Aufgaben neu beginnen?\n\nDie beschädigte Datei bleibt unter „Sicherungen“ im Projektordner erhalten.')) restoreTasks({ tasks: [] });
}

async function restoreTrashedProject(id) {
  try {
    const { name } = await postJson('/api/trash/restore', { id });
    showToast(`Projekt „${name}“ wiederhergestellt`);
    loadProjectMenu();
    openBackupModal();
  } catch (e) {
    showToast(`Wiederherstellen fehlgeschlagen: ${e.message}`, 'error', { duration: 6000 });
  }
}
