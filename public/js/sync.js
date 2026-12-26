// Abgleich mit OneDrive (nur in der Android-App; am PC übernimmt das der OneDrive-Client von Windows)
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

let syncStatus = null;
let syncRefreshTimer = null;
let syncProjectSeen = false; // das offene Projekt gab es schon – fehlt es später, wurde es woanders gelöscht

async function initSync() {
  try {
    syncStatus = await (await fetch('/api/sync', { cache: 'no-store' })).json();
  } catch (e) { return; }
  if (!syncStatus.available) return;
  document.getElementById('syncMenuButton').classList.remove('hidden');
  document.getElementById('btnSync').classList.remove('hidden');
  window.addEventListener('boardsync', e => onSyncEvent(e.detail || []));
  renderSyncStatus();
  onSyncEvent([]);
  syncAfterSwitch();
}

async function onSyncEvent(changed) {
  try {
    syncStatus = await (await fetch('/api/sync', { cache: 'no-store' })).json();
  } catch (e) { return; }
  renderSyncStatus();
  const name = currentWorkspace.projectName;
  const projects = await fetch('/api/projects', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
  if (!projects) return;
  if (projects.some(p => p.name === name)) syncProjectSeen = true;
  else if (syncProjectSeen && !projectDeleted) {
    projectDeleted = true; // nicht durch Speichern neu anlegen – es liegt im Papierkorb
    alert(`Das Projekt „${name}“ wurde auf einem anderen Gerät gelöscht.\n\nDu findest es unter „Sicherungen & Papierkorb“.`);
    location.href = `?projekt=${encodeURIComponent(projects.length ? projects[0].name : DEFAULT_SERVER_PROJECT)}`;
    return;
  }
  if (!changed.length) return;
  loadProjectMenu();
  refreshProjects();
  if (changed.includes(name)) refreshWhenIdle();
}

// Neuen Stand erst zeigen, wenn gerade nichts bearbeitet wird
function refreshWhenIdle() {
  clearTimeout(syncRefreshTimer);
  if (isAnyModalOpen() || isGanttDragging() || serverSaveInFlight || serverSavePending) {
    syncRefreshTimer = setTimeout(refreshWhenIdle, 1500);
    return;
  }
  refreshFromServer();
}

function renderSyncStatus() {
  const s = syncStatus;
  const button = document.getElementById('btnSync');
  button.classList.toggle('text-rose-600', !!s.error);
  button.classList.toggle('dark:text-rose-400', !!s.error);
  setIcon(document.getElementById('btnSyncIcon'), s.running ? 'refresh-cw' : 'cloud', `px-0.5${s.running ? ' animate-spin' : ''}`);

  const last = s.lastSync ? new Date(s.lastSync).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : null;
  const state = !s.signedIn ? 'Nicht angemeldet – die Projekte liegen nur auf diesem Gerät.'
    : s.running ? 'Abgleich läuft …'
    : last ? `Letzter Abgleich: ${last}` : 'Noch nicht abgeglichen.';
  document.getElementById('syncState').innerText = state;
  const error = document.getElementById('syncError');
  error.innerText = s.error || '';
  error.classList.toggle('hidden', !s.error);
  document.getElementById('syncSignedOut').classList.toggle('hidden', s.signedIn);
  document.getElementById('syncSignedIn').classList.toggle('hidden', !s.signedIn);
  document.getElementById('btnSyncNow').disabled = s.running;
}

function openSyncModal() {
  document.getElementById('dropdownMenu').classList.add('hidden');
  const input = document.getElementById('syncClientId');
  if (!input.value) input.value = syncStatus.clientId || '';
  document.getElementById('syncModal').classList.remove('hidden');
}

function closeSyncModal() {
  document.getElementById('syncModal').classList.add('hidden');
}

async function syncAction(action, body = {}) {
  try {
    syncStatus = await postJson(`/api/sync/${action}`, body);
    renderSyncStatus();
  } catch (e) {
    showToast(e.message, 'error', { duration: 6000 });
  }
}

function signInSync() {
  syncAction('signin', { clientId: document.getElementById('syncClientId').value.trim() });
}

function signOutSync() {
  if (confirm('Von OneDrive abmelden?\n\nDie Projekte bleiben auf diesem Gerät und in OneDrive erhalten, werden aber nicht mehr abgeglichen.')) syncAction('signout');
}
