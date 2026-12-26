// Dateianhänge: Bereich im Aufgaben-Editor, Öffnen, Büroklammer in den Ansichten
// Die Dateien liegen im Projektordner unter anhaenge/, die Aufgabe nennt sie in task.attachments.
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

const ATTACHMENT_IMAGE = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i;
const ATTACHMENT_MAX = 100 * 1024 * 1024;      // wie BoardStore.MaxAttachment
const ATTACHMENT_AUTOLOAD = 3 * 1024 * 1024;   // bis zu dieser Größe holt das Handy Bilder von selbst

// Zustand des offenen Formulars; wird je Aufgabe neu angelegt, spätes Eintreffen erkennt man daran
let formAttachments = { items: [], added: [], removed: [], present: null, busy: 0, failed: new Set() };

function attachmentUrl(file, action = '') {
  return `${apiUrl('attachments')}/${encodeURIComponent(file)}${action}`;
}

function formatFileSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`;
}

function attachmentCountText(n) {
  return n === 1 ? '1 Anhang' : `${n} Anhänge`;
}

// Büroklammer mit Anzahl für Liste, Gantt, Kanban und Tabelle
function getAttachmentBadge(task) {
  const list = task.attachments || [];
  if (!list.length) return '';
  const names = list.map(a => a.name).join(', ');
  return `<span class="attachment-badge" title="${escapeHTML(`${attachmentCountText(list.length)}: ${names}`)}">${icon('paperclip')}${list.length}</span>`;
}

// -------------------------------------------------------------
// FORMULAR
// -------------------------------------------------------------
function resetFormAttachments(task) {
  const form = { items: [...((task && task.attachments) || [])], added: [], removed: [], present: null, busy: 0, failed: new Set() };
  formAttachments = form;
  renderFormAttachments();
  if (form.items.length) loadAttachmentPresence(form);
}

// Welche Dateien sind auf diesem Gerät? Kleine Bilder holt das Handy gleich für die Vorschau.
async function loadAttachmentPresence(form) {
  try {
    const data = await (await fetch(apiUrl('attachments'), { cache: 'no-store' })).json();
    form.present = new Set([...data.files, ...form.added]);
  } catch (e) { return; }
  if (form !== formAttachments) return;
  renderFormAttachments();
  if (!IS_MOBILE_APP) return;
  for (const a of form.items.filter(a => ATTACHMENT_IMAGE.test(a.name) && a.size <= ATTACHMENT_AUTOLOAD && !form.present.has(a.file))) {
    if (form !== formAttachments) return;
    if (await loadAttachment(a.file, form)) break; // kein Netz: nicht jede einzeln versuchen
  }
}

// Fehlt die Datei auf diesem Gerät, aus OneDrive holen. Liefert die Fehlermeldung oder ''.
async function loadAttachment(file, form = formAttachments) {
  try {
    const res = await fetch(attachmentUrl(file, '/load'), { cache: 'no-store' });
    if (!res.ok) return (await res.json()).error || `HTTP ${res.status}`;
  } catch (e) { return e.message; }
  if (form.present) form.present.add(file);
  if (form === formAttachments) renderFormAttachments();
  return '';
}

function renderFormAttachments() {
  const { items, present, busy, failed } = formAttachments;
  document.getElementById('taskAttachmentCount').textContent = items.length ? `(${items.length})` : '';
  document.getElementById('taskAttachmentBusy').classList.toggle('hidden', !busy);
  const list = document.getElementById('taskAttachmentList');
  list.classList.toggle('hidden', !items.length);
  list.innerHTML = items.map((a, i) => {
    const here = !present || present.has(a.file);
    const preview = present && here && ATTACHMENT_IMAGE.test(a.name) && !failed.has(a.file);
    const missing = IS_MOBILE_APP ? 'antippen zum Laden' : 'noch nicht übertragen';
    return `
      <li class="attachment-row">
        <button type="button" data-attachment-open="${i}" title="${escapeHTML(a.name)} öffnen">
          <span class="attachment-thumb">${preview ? `<img src="${escapeHTML(attachmentUrl(a.file))}" alt="" decoding="async" data-attachment-image="${i}" />` : icon('file-text')}</span>
          <span class="min-w-0 flex-1">
            <span class="block truncate font-medium text-slate-800 dark:text-slate-200">${escapeHTML(a.name)}</span>
            <span class="block text-[11px] text-slate-500 dark:text-slate-400">${[formatFileSize(a.size), here ? '' : missing].filter(Boolean).join(' · ')}</span>
          </span>
        </button>
        <button type="button" data-attachment-remove="${i}" class="attachment-remove" aria-label="${escapeHTML(a.name)} entfernen" title="Entfernen">${icon('x')}</button>
      </li>`;
  }).join('');
}

function addFormAttachment(form, entry) {
  form.items.push(entry);
  form.added.push(entry.file);
  if (form.present) form.present.add(entry.file);
  else form.present = new Set(form.items.map(a => a.file));
}

// Datei ist abgelegt, das Formular aber schon zu: wieder wegräumen
function withdrawAttachment(file) {
  fetch(attachmentUrl(file), { method: 'DELETE' }).catch(() => {});
}

// Während action läuft, ist Speichern gesperrt
async function whileAttaching(action) {
  const form = formAttachments;
  form.busy++;
  renderFormAttachments();
  try {
    for (const entry of await action()) {
      if (form === formAttachments) addFormAttachment(form, entry);
      else withdrawAttachment(entry.file);
    }
  } catch (e) {
    showToast(e.message, 'error', { duration: 6000 });
  } finally {
    form.busy--;
    if (form === formAttachments) renderFormAttachments();
  }
}

// source: 'file' oder 'camera' (nur Handy)
function pickAttachments(source) {
  if (window.BoardFiles) {
    whileAttaching(async () => {
      const r = await window.BoardFiles.pick(currentWorkspace.projectName, source);
      if (r.error) showToast(r.error, 'error', { duration: 6000 });
      return r.files || [];
    });
    return;
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.onchange = () => attachFiles(input.files);
  input.click();
}

async function attachFiles(files) {
  for (const file of [...files]) {
    await whileAttaching(async () => {
      if (file.size > ATTACHMENT_MAX) throw new Error(`„${file.name}“ ist zu groß (höchstens ${ATTACHMENT_MAX / 1024 / 1024} MB)`);
      let body;
      // als Bytes, denn die Desktop-App bekommt den Inhalt eines File-Objekts nicht zu sehen
      try { body = await file.arrayBuffer(); } catch (e) { throw new Error(`„${file.name}“ kann nicht gelesen werden (Ordner lassen sich nicht anhängen)`); }
      const res = await fetch(apiUrl('attachments', { name: file.name }), { method: 'POST', body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`„${file.name}“: ${data.error || `HTTP ${res.status}`}`);
      return [data];
    });
  }
}

function removeFormAttachment(index) {
  const [entry] = formAttachments.items.splice(index, 1);
  if (!entry) return;
  if (formAttachments.added.includes(entry.file)) {
    formAttachments.added = formAttachments.added.filter(f => f !== entry.file);
    withdrawAttachment(entry.file);
  } else formAttachments.removed.push(entry.file);
  renderFormAttachments();
}

async function openAttachment(entry) {
  if (!entry) return;
  const form = formAttachments;
  if (!form.present || !form.present.has(entry.file)) {
    if (IS_MOBILE_APP) showToast(`„${entry.name}“ wird geladen …`, 'info');
    const error = await loadAttachment(entry.file, form);
    if (error) { showToast(error, 'error', { duration: 6000 }); return; }
    if (form !== formAttachments) return; // inzwischen geschlossen
  }
  if (window.BoardFiles) {
    const r = await window.BoardFiles.open(currentWorkspace.projectName, entry.file);
    if (r.error) showToast(r.error, 'error', { duration: 6000 });
  } else if (window.chrome && window.chrome.webview) {
    window.chrome.webview.postMessage({ type: 'openAttachment', project: currentWorkspace.projectName, file: entry.file });
  } else window.open(attachmentUrl(entry.file));
}

// Beim Speichern: Änderungen des Formulars auf den aktuellen Stand der Aufgabe anwenden (undefined = keine Anhänge)
function takeFormAttachments(current = []) {
  const { items, added, removed } = formAttachments;
  const list = [...current.filter(a => !removed.includes(a.file)), ...items.filter(a => added.includes(a.file))];
  formAttachments = { items: [], added: [], removed: [], present: null, busy: 0, failed: new Set() };
  return list.length ? list : undefined;
}

// Abgebrochen: was nur für dieses Formular abgelegt wurde, wieder wegräumen
function discardFormAttachments() {
  const { added } = formAttachments;
  resetFormAttachments(null);
  added.forEach(withdrawAttachment);
}

function initAttachments() {
  if (!SERVER_MODE) { // ohne Programm gibt es keinen Ort für die Dateien
    document.getElementById('taskFormAttachments').classList.add('hidden');
    return;
  }
  const list = document.getElementById('taskAttachmentList');
  list.addEventListener('click', e => {
    const open = e.target.closest('[data-attachment-open]');
    const remove = e.target.closest('[data-attachment-remove]');
    if (open) openAttachment(formAttachments.items[Number(open.dataset.attachmentOpen)]);
    else if (remove) removeFormAttachment(Number(remove.dataset.attachmentRemove));
  });
  // nicht darstellbares Bild: Symbol statt leerem Rahmen
  list.addEventListener('error', e => {
    const entry = formAttachments.items[Number(e.target.dataset.attachmentImage)];
    if (!entry) return;
    formAttachments.failed.add(entry.file);
    renderFormAttachments();
  }, true);

  if (IS_MOBILE_APP) return;
  // Dateien aus dem Explorer irgendwo auf den Editor ziehen
  const modal = document.getElementById('taskModal');
  const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const mark = on => modal.classList.toggle('attachment-drop', on);
  modal.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    mark(true);
  });
  modal.addEventListener('dragleave', e => { if (!modal.contains(e.relatedTarget)) mark(false); });
  modal.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    mark(false);
    attachFiles(e.dataTransfer.files);
  });
  if (window.chrome && window.chrome.webview) {
    window.chrome.webview.addEventListener('message', e => {
      if (e.data && e.data.type === 'openAttachment') showToast(e.data.message, e.data.ok ? 'info' : 'error', { duration: 6000 });
    });
  }
}

// -------------------------------------------------------------
// NICHT MEHR VERWENDETE DATEIEN ("Sicherungen & Papierkorb", nur am PC)
// -------------------------------------------------------------
async function renderUnusedAttachments() {
  const el = document.getElementById('unusedAttachments');
  let data = { unused: 0 };
  try { data = await (await fetch(apiUrl('attachments'), { cache: 'no-store' })).json(); } catch (e) {}
  el.innerHTML = data.unused
    ? `<div class="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800">
        <span>${data.unused === 1 ? '1 Datei' : `${data.unused} Dateien`}, ${formatFileSize(data.unusedSize)}</span>
        <button type="button" onclick="deleteUnusedAttachments(${data.unused})" class="flex-shrink-0 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-medium transition">Endgültig löschen</button>
      </div>`
    : '<p class="text-slate-400 dark:text-slate-500">Keine. Entfernte Anhänge erscheinen hier nach einem Tag.</p>';
}

async function deleteUnusedAttachments(count) {
  if (!confirm(`${count === 1 ? '1 Datei' : `${count} Dateien`} endgültig löschen?\n\nKeine Aufgabe verwendet sie mehr. Ältere Sicherungen zeigen diese Anhänge danach nur noch mit Namen.`)) return;
  try {
    const res = await fetch(apiUrl('attachments'), { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    showToast(data.deleted === 1 ? '1 Datei gelöscht' : `${data.deleted} Dateien gelöscht`);
  } catch (e) { showToast(`Nicht gelöscht: ${e.message}`, 'error', { duration: 6000 }); }
  renderUnusedAttachments();
}
