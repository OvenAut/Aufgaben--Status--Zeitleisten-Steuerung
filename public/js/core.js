// Kern: Theme, Workspace, Zustand, Laden, Gruppierung, Filter, Badges
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

// Theme Management (Light / Dark)
const THEME_STORAGE_KEY = 'project_board_theme';
const COLORS_STORAGE_KEY = 'project_board_colors'; // Farbthema, siehe css/themes.css

function initTheme() {
  const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
  // erster Start: Hell/Dunkel wie in Windows (bzw. im Betriebssystem) eingestellt, danach die eigene Wahl
  const systemDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const isDark = savedTheme !== null ? savedTheme === 'dark' : systemDark;
  setColors(localStorage.getItem(COLORS_STORAGE_KEY) === 'green' ? 'green' : 'blue');
  applyTheme(isDark);
}

function applyTheme(isDark) {
  const html = document.documentElement;
  const themeIcon = document.getElementById('themeToggleIcon');
  const themeLabel = document.getElementById('themeToggleLabel');

  if (isDark) {
    html.classList.add('dark');
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    setIcon(themeIcon, 'sun', 'w-4 text-amber-400');
    if (themeLabel) themeLabel.innerText = 'Hellmodus';
  } else {
    html.classList.remove('dark');
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    setIcon(themeIcon, 'moon', 'w-4 text-indigo-500');
    if (themeLabel) themeLabel.innerText = 'Dunkelmodus';
  }

  // Programmfenster bzw. Status- und Navigationsleiste passend zur Oberfläche einfärben
  if (window.chrome && window.chrome.webview) {
    window.chrome.webview.postMessage({
      type: 'theme', dark: isDark, page: themeColor('page'), header: themeColor('header'), panel: themeColor('panel'),
      darkHeader: isDark || html.dataset.colors === 'blue'
    });
  }

  if (tasks && tasks.length > 0) {
    render();
  }
}

// Farbe des Themas als #rrggbb
function themeColor(name) {
  const rgb = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim().split(/\s+/).slice(0, 3);
  return '#' + rgb.map(v => Number(v).toString(16).padStart(2, '0')).join('');
}

function setColors(colors) {
  document.documentElement.dataset.colors = colors;
  document.getElementById('colorsToggleLabel').innerText = colors === 'blue' ? 'Farben: Grün' : 'Farben: Blau & Orange';
}

function toggleColors() {
  const next = document.documentElement.dataset.colors === 'blue' ? 'green' : 'blue';
  const isDark = document.documentElement.classList.contains('dark');
  localStorage.setItem(COLORS_STORAGE_KEY, next);
  setColors(next);
  applyTheme(isDark);
  showToast(next === 'green' ? 'Farben: Grün' : isDark ? 'Farben: Nachtblau & Bernstein' : 'Farben: Blau & Orange');
}

function toggleTheme() {
  const isDark = document.documentElement.classList.contains('dark');
  applyTheme(!isDark);
  showToast(!isDark ? 'Dunkelmodus aktiviert' : 'Hellmodus aktiviert');
}

// Dynamic project workspace & storage key resolution based on pathname
// Server-Modus: Normalfall in der Desktop-App (und im DevHost) – Daten liegen im Ordner daten.
// Per Doppelklick geöffnet (file://) zeigt die Datei nur noch alte Browser-Daten, z. B. für den Export.
// Android-App: schlankere Oberfläche (Klasse von bridge.js)
const IS_MOBILE_APP = document.documentElement.classList.contains('mobile-app');
const SERVER_MODE = location.protocol === 'http:' || location.protocol === 'https:';
const DEFAULT_SERVER_PROJECT = 'Hauptprojekt';

function detectProjectWorkspace() {
  if (SERVER_MODE) {
    const projectName = (new URLSearchParams(location.search).get('projekt') || DEFAULT_SERVER_PROJECT).trim() || DEFAULT_SERVER_PROJECT;
    return { projectName, filename: 'Server', storageKey: `project_board_server_${projectName}` };
  }
  let rawPath = window.location.pathname || '';
  rawPath = rawPath.replace(/\\/g, '/');
  const segments = rawPath.split('/').filter(Boolean);
  let filename = segments.length > 0 ? segments[segments.length - 1] : '';

  filename = filename.split('?')[0].split('#')[0];

  let projectName = 'Projekt';
  if (filename && filename.toLowerCase().endsWith('.html')) {
    projectName = filename.substring(0, filename.length - 5);
  } else if (filename) {
    projectName = filename;
  }

  projectName = decodeURIComponent(projectName).trim();
  if (!projectName || projectName.toLowerCase() === 'index') {
    projectName = 'Hauptprojekt';
  }

  const storageKey = `project_board_data_${projectName}`;
  return { projectName, filename: filename || 'lokale Datei', storageKey };
}

const currentWorkspace = detectProjectWorkspace();
const STORAGE_KEY = currentWorkspace.storageKey;

// Automation & Engineering Tasks
// als Funktion, damit "heute" stimmt, auch wenn das Programm tagelang läuft
const buildDefaultTasks = () => [
  {
    id: 't-1',
    title: 'Werkstückstatus aus HMI an PLC übertragen',
    group: 'HMI ↔ PLC Kommunikation',
    phase: 'Schnittstellen',
    priority: 'Hoch',
    status: 'Offen',
    progress: 0,
    startDate: addDays(0),
    endDate: addDays(5),
    dependsOn: [],
    nextAction: 'DB-Struktur in TIA Portal anlegen',
    notes: 'Handshake-Bits für Werkstückfreigabe definieren.'
  },
  {
    id: 't-2',
    title: 'Kontrollbild nach Türschließung im Relais',
    group: 'Maschinentests',
    phase: 'Inbetriebnahme',
    priority: 'Mittel',
    status: 'Offen',
    progress: 0,
    startDate: addDays(0),
    endDate: addDays(4),
    dependsOn: [],
    nextAction: 'Sicherheitskreis-Verriegelung prüfen',
    notes: 'Visuelle Rückmeldung am HMI-Panel verifizieren.'
  },
  {
    id: 't-3',
    title: 'FG14 Schublade Klopfer programmieren',
    group: 'FG14 Klopfer',
    phase: 'Umsetzung',
    priority: 'Hoch',
    status: 'In Arbeit',
    progress: 40,
    startDate: addDays(0),
    endDate: addDays(4),
    dependsOn: [],
    nextAction: 'Zylinder-Ansteuerung und Taktsignale einprogrammieren',
    notes: 'Voraussetzung für den anschließenden Klopfer-Zyklustest.'
  },
  {
    id: 't-4',
    title: 'Klopfer-Zyklus testen',
    group: 'FG14 Klopfer',
    phase: 'Inbetriebnahme',
    priority: 'Hoch',
    status: 'Offen',
    progress: 0,
    startDate: addDays(5),
    endDate: addDays(9),
    dependsOn: ['t-3'],
    nextAction: 'Sensorabfragen und Zylinderhub im Tippbetrieb prüfen',
    notes: 'Darf erst starten, wenn die Klopfer-Programmierung abgeschlossen ist.'
  },
  {
    id: 't-5',
    title: 'Umrüstprozess fertig programmieren',
    group: 'Umrüstung',
    phase: 'Umsetzung',
    priority: 'Mittel',
    status: 'In Arbeit',
    progress: 70,
    startDate: addDays(-2),
    endDate: addDays(3),
    dependsOn: [],
    nextAction: 'Rezepturverwaltung für Werkzeugwechsel abschließen',
    notes: 'Bereits zu 70% parametriert.'
  },
  {
    id: 't-6',
    title: 'Umrüstprozess testen',
    group: 'Umrüstung',
    phase: 'Inbetriebnahme',
    priority: 'Mittel',
    status: 'Offen',
    progress: 0,
    startDate: addDays(4),
    endDate: addDays(7),
    dependsOn: ['t-5'],
    nextAction: 'Werkzeugwechsel mit Musterteilen durchspielen',
    notes: 'Hängt direkt an der Umrüstprogrammierung.'
  },
  {
    id: 't-7',
    title: 'Leerfahrt der Maschine testen',
    group: 'Maschinentests',
    phase: 'Inbetriebnahme',
    priority: 'Niedrig',
    status: 'Offen',
    progress: 0,
    startDate: addDays(0),
    endDate: addDays(3),
    dependsOn: [],
    nextAction: 'Not-Aus Kreise und Achsendschalter abfahren',
    notes: 'Grundlegende Maschinenbewegung sicherstellen.'
  },
  {
    id: 't-8',
    title: 'Reset-Funktion testen',
    group: 'Maschinentests',
    phase: 'Inbetriebnahme',
    priority: 'Mittel',
    status: 'Offen',
    progress: 0,
    startDate: addDays(10),
    endDate: addDays(13),
    dependsOn: ['t-7', 't-4'],
    nextAction: 'Schrittketten-Reset bei laufendem Zyklus simulieren',
    notes: 'Erst nach Leerfahrt und Klopfer-Zyklustest. Sicherstellen, dass keine Zylinder in Zwischenstellung verharren.'
  }
];

let tasks = [];
let currentView = 'gantt'; // am Handy beginnt es mit der Liste, siehe loadTasks
let onlyOpen = false; // Erledigtes und Abgebrochenes ausblenden (nur Android-App, siehe mobile.js)
let sortColumn = null;
let sortAsc = true;
let draggedTaskId = null;
let draggedLeftTaskId = null;

// Vergrößerung der Schrift am Handy (Schriftgröße von Android, gesetzt in MainActivity.cs); am PC immer 1.
// CSS rechnet mit --text-scale und --name-h, damit Zeilen und Spalten mitwachsen.
let textScale = 1;
let nameLineH = 20; // Handy: Zeile mit dem Namen über dem Balken
function measureTextScale() {
  if (!IS_MOBILE_APP) return;
  const probe = document.createElement('span');
  probe.style.fontSize = '100px';
  document.documentElement.appendChild(probe);
  textScale = Math.max(1, parseFloat(getComputedStyle(probe).fontSize) / 100 || 1);
  probe.remove();
  nameLineH = Math.round(20 * textScale);
  document.documentElement.style.setProperty('--text-scale', textScale);
  document.documentElement.style.setProperty('--name-h', `${nameLineH}px`);
}
measureTextScale();
window.addEventListener('boardfont', () => { measureTextScale(); render(); });

// Zoom = Pixel pro Tag (stufenlos). Klein = mehr Zeitraum sichtbar, groß = mehr Details.
// Am Handy richten sich die Stufen nach der Breite: 7 Tage, 2½ Wochen, 6 Wochen, 1 Jahr auf einmal.
const PHONE_TIMELINE_PX = IS_MOBILE_APP ? Math.max(200, Math.min(screen.width, screen.height) - 18 - 58 * textScale) : 0;
const ZOOM_PRESETS = IS_MOBILE_APP
  ? { day: PHONE_TIMELINE_PX / 7, week: PHONE_TIMELINE_PX / 17, month: PHONE_TIMELINE_PX / 45, year: PHONE_TIMELINE_PX / 365 }
  : { day: 64, week: 42, month: 20, year: 3 };
const ZOOM_MIN = IS_MOBILE_APP ? 0.5 : 2;
const ZOOM_MAX = 140;
const ZOOM_KEY = `${STORAGE_KEY}_zoom${IS_MOBILE_APP ? '_handy' : ''}`;
let ganttDayWidth = ZOOM_PRESETS.week;
let ganttMinDate = null;

// Grouping State
const NO_GROUP = 'Ohne Gruppe';
const NO_PHASE = 'Ohne Phase';
const PHASE_ORDER = ['Konzept', 'Vorbereitung', 'Umsetzung', 'Schnittstellen', 'Inbetriebnahme', 'Doku'];
const STATUS_ORDER = ['Offen', 'In Arbeit', 'Im Testen', 'Blockiert', 'Erledigt', 'Abgebrochen'];
const STATUS_COLORS = { 'Offen': '#64748b', 'In Arbeit': '#3b82f6', 'Im Testen': '#8b5cf6', 'Blockiert': '#f43f5e', 'Erledigt': '#10b981', 'Abgebrochen': '#94a3b8' };

// Abgeschlossen = blockiert keine Nachfolger mehr
function isClosed(t) {
  return t.status === 'Erledigt' || t.status === 'Abgebrochen';
}

// Fertig = tatsächliche Termine: nicht mehr ziehbar, wandert nicht mit Vorgängern mit (im Editor weiter änderbar)
function hasFixedDates(t) {
  return t.status === 'Erledigt' || t.progress >= 100;
}

// Status setzen und Verlauf mitschreiben (Grundlage für Tages- und Wochenbericht)
function setTaskStatus(task, newStatus) {
  if (!task || task.status === newStatus) return;
  if (newStatus === 'Erledigt') setActualEnd(task);
  else if (task.status === 'Erledigt') restoreOpenDates(task);
  const now = new Date().toISOString();
  task.prevStatus = task.status || '';
  task.status = newStatus;
  task.statusChangedAt = now;
  task.updatedAt = now;
  task.doneAt = newStatus === 'Erledigt' ? now : '';
  task.blockedSince = newStatus === 'Blockiert' ? now : '';
  if (newStatus === 'Erledigt') task.progress = 100;
  if (newStatus === 'Offen' && task.progress === 100) task.progress = 0;
}

// Erledigt = tatsächliches Ende ist heute, auch an Wochenenden und Feiertagen.
// Die bisherigen Termine bleiben in openStart/openEnd, falls die Aufgabe wieder geöffnet wird.
// Meilensteine sind feste Termine und behalten ihr Datum.
function setActualEnd(task) {
  if (task.milestone) return;
  const today = dayKey(new Date());
  task.openStart = task.startDate || '';
  task.openEnd = task.endDate || '';
  task.endDate = today;
  if (task.startDate > today) task.startDate = today;
}

function restoreOpenDates(task) {
  // von Hand geänderte Termine nicht überschreiben
  if (task.openEnd && task.endDate === dayKey(task.doneAt)) {
    task.startDate = task.openStart || task.startDate;
    task.endDate = task.openEnd;
  }
  delete task.openStart;
  delete task.openEnd;
}

function getStatusOptions(selected) {
  return STATUS_ORDER.map(st => `<option value="${st}" ${st === selected ? 'selected' : ''}>${st}</option>`).join('');
}
const GROUP_COLORS = ['#6366f1', '#f59e0b', '#06b6d4', '#d946ef', '#84cc16', '#f97316', '#0ea5e9', '#8b5cf6', '#14b8a6', '#ec4899'];
const GROUPBY_KEY = `${STORAGE_KEY}_groupby`;
const COLLAPSED_KEY = `${STORAGE_KEY}_collapsed`;
let groupBy = 'group';
let collapsedGroups = new Set();
let openedDoneGroups = new Set(); // von Hand aufgeklappte fertige Gruppen im Gantt, gilt bis zum Neustart

// Gantt Layout
const rowHeight = () => (IS_MOBILE_APP ? 28 + nameLineH : 56);
const groupRowHeight = () => (IS_MOBILE_APP ? 20 + nameLineH : 40);

// Interactive Dependency Linking State (2D)
let linkingPredecessorId = null;
let linkingStartCoords = null;
let cachedBarPositions = {};
let cachedGroupPositions = {};

// -------------------------------------------------------------
// GENERAL APP & TASK LOGIC
// -------------------------------------------------------------
function initWorkspaceUI() {
  const headerTitle = document.getElementById('projectHeaderTitle');
  const dropdownTitle = document.getElementById('dropdownWorkspaceTitle');

  if (headerTitle) {
    headerTitle.innerText = currentWorkspace.projectName;
    // Details nur noch als Tooltip
    headerTitle.title = SERVER_MODE
      ? `Projekt "${currentWorkspace.projectName}" – gespeichert in daten/${currentWorkspace.projectName}/tasks.json, mit Änderungsprotokoll`
      : `Projekt "${currentWorkspace.projectName}" – gespeichert nur in diesem Browser (${currentWorkspace.storageKey})`;
  }
  if (SERVER_MODE) showAppVersion();
  if (dropdownTitle) dropdownTitle.innerText = `Workspace: ${currentWorkspace.projectName}`;
  document.title = `${currentWorkspace.projectName} – Projekt-Status-Board`;
}

// Version des laufenden Programms, unten im Menü
async function showAppVersion() {
  try {
    const { version } = await (await fetch('/api/health', { cache: 'no-store' })).json();
    document.getElementById('appVersion').innerText = `Version ${version}`;
  } catch (e) {}
}

// Abhängigkeiten werden als Array von Vorgänger-IDs gespeichert.
// Ältere Daten (ein einzelner String) werden beim Laden konvertiert.
function normalizeDeps(val) {
  if (Array.isArray(val)) return [...new Set(val.map(v => String(v).trim()).filter(Boolean))];
  if (!val) return [];
  return [...new Set(String(val).split(',').map(v => v.trim()).filter(Boolean))];
}

function normalizeTask(t) {
  return {
    ...t,
    // ohne eindeutige Kennung kann nicht gespeichert werden (z. B. fremde JSON-Dateien)
    id: t.id ? String(t.id) : `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    group: (t.group || t.gruppe || '').trim(),
    startDate: t.startDate || t.deadline || toISO(new Date()),
    // ohne Ende (konnte 1.7.0 bis 1.7.2 speichern): 5 Tage ab heute, aber nie vor dem Start
    endDate: t.endDate || t.deadline || shiftDay(t.startDate > addDays(0) ? t.startDate : addDays(0), 5),
    dependsOn: normalizeDeps(t.dependsOn || t.depends_on),
    attachments: normalizeAttachments(t.attachments),
    progress: typeof t.progress === 'number' ? t.progress : (t.status === 'Erledigt' ? 100 : 0)
  };
}

// nur brauchbare Einträge (fremde JSON-Dateien); undefined = keine, das Feld wird dann nicht gespeichert
function normalizeAttachments(list) {
  const valid = Array.isArray(list) ? list.filter(a => a && typeof a.file === 'string' && a.file).map(a => ({ ...a, name: String(a.name || a.file) })) : [];
  return valid.length ? valid : undefined;
}

function dropDanglingDeps() {
  const ids = new Set(tasks.map(t => t.id));
  tasks.forEach(t => { t.dependsOn = t.dependsOn.filter(id => ids.has(id) && id !== t.id); });
}

async function loadTasks() {
  initTheme();
  initWorkspaceUI();
  try {
    if (SERVER_MODE) {
      await loadTasksFromServer();
    } else {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        tasks = JSON.parse(stored).map(normalizeTask);
        dropDanglingDeps();
        resetUndo();
      } else {
        tasks = buildDefaultTasks().map(normalizeTask);
        saveTasks();
      }
    }
  } catch (e) {
    console.error('Fehler beim Laden:', e);
    tasks = SERVER_MODE ? [] : buildDefaultTasks().map(normalizeTask);
    if (SERVER_MODE) blockSaving(readStored(STORAGE_KEY));
  }
  if (SERVER_MODE) loadProjectMenu();

  try {
    groupBy = localStorage.getItem(GROUPBY_KEY) || 'group';
    collapsedGroups = new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]'));
  } catch (e) {
    groupBy = 'group';
    collapsedGroups = new Set();
  }
  document.getElementById('groupBySelect').value = groupBy;

  initTimelineScrollSync('gantt');
  initGanttZoom();
  initPlanView();
  initGanttDrag();
  initPrint();
  initMobile();
  initProjects();
  initAttachments();
  switchView(takeSwitchedView() || (IS_MOBILE_APP ? 'list' : 'gantt'));
  initAutoExtend();
  initHoverCard();
  initLayout();
  initStorage();
  initSync();
  if (SERVER_MODE) initUpdates();
  openRequestedTask();
}

function saveViewState() {
  try {
    localStorage.setItem(GROUPBY_KEY, groupBy);
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsedGroups]));
  } catch (e) {}
}

// Linke Aufgabenliste und Timeline vertikal synchron scrollen
function initTimelineScrollSync(view) {
  const left = document.getElementById(`${view}LabelScroll`);
  const right = document.getElementById(`${view}TimelineWrapper`);
  let lock = null;
  const sync = (src, dst) => () => {
    if (lock && lock !== src) return;
    lock = src;
    dst.scrollTop = src.scrollTop;
    requestAnimationFrame(() => { lock = null; });
  };
  left.addEventListener('scroll', sync(left, right));
  right.addEventListener('scroll', sync(right, left));
}

// -------------------------------------------------------------
// GROUPING
// -------------------------------------------------------------
function getGroupKey(t, mode = groupBy) {
  if (mode === 'phase') return t.phase || NO_PHASE;
  if (mode === 'status') return t.status || 'Offen';
  if (mode === 'group') return t.group || NO_GROUP;
  return null;
}

function getAllGroupNames() {
  const names = [];
  tasks.forEach(t => { if (t.group && !names.includes(t.group)) names.push(t.group); });
  return names;
}

// Liefert [{ key, tasks }] in stabiler Reihenfolge
function buildGroups(list, mode = groupBy) {
  if (mode === 'none') return [{ key: null, tasks: list }];
  const map = new Map();
  let order;
  if (mode === 'phase') order = PHASE_ORDER;
  else if (mode === 'status') order = STATUS_ORDER;
  else order = [...getAllGroupNames(), NO_GROUP];
  order.forEach(k => map.set(k, []));
  list.forEach(t => {
    const k = getGroupKey(t, mode);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(t);
  });
  return [...map.entries()].filter(([, ts]) => ts.length > 0).map(([key, ts]) => ({ key, tasks: ts }));
}

function getGroupColor(key) {
  if (groupBy === 'status') {
    return STATUS_COLORS[key] || '#64748b';
  }
  if (!key || key === NO_GROUP) return '#94a3b8';
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return GROUP_COLORS[h % GROUP_COLORS.length];
}

// Fortschritt einer Gruppe, nach Dauer gewichtet. 100 nur, wenn wirklich alles auf 100 steht.
function getGroupProgress(list) {
  let weight = 0, sum = 0;
  list.forEach(t => {
    const days = Math.max(1, dayDiff(t.startDate, t.endDate) + 1) || 1;
    weight += days;
    sum += (t.progress || 0) * days;
  });
  const pct = weight ? Math.round(sum / weight) : 0;
  return pct === 100 && list.some(t => (t.progress || 0) < 100) ? 99 : pct;
}

// Gantt und PDF: Gruppen mit wenig Fortschritt oben, fertige unten. Phasen und Status behalten ihre feste Reihenfolge.
function buildGanttGroups(list) {
  const groups = buildGroups(list);
  if (groupBy !== 'group') return groups;
  const pct = new Map(groups.map(g => [g, getGroupProgress(g.tasks)]));
  return groups.sort((a, b) => pct.get(a) - pct.get(b));
}

// Fertig = alle Aufgaben der Gruppe auf 100 %, auch die gerade ausgefilterten
function isDoneGroup(key) {
  if (groupBy !== 'group' || key === null) return false;
  const list = tasks.filter(t => getGroupKey(t) === key);
  return list.length > 0 && getGroupProgress(list) === 100;
}

// Fertige Gruppen sind im Gantt von selbst zugeklappt, außer man sucht gerade etwas oder filtert nach einer Gruppe
function isAutoCollapsed(key) {
  return currentView === 'gantt' && isDoneGroup(key) &&
    !document.getElementById('filterSearch').value.trim() && document.getElementById('filterGroup').value === 'ALL';
}

function collapseId(key) {
  return `${groupBy}:${key}`;
}

function isGroupCollapsed(key) {
  if (key === null) return false;
  return isAutoCollapsed(key) ? !openedDoneGroups.has(collapseId(key)) : collapsedGroups.has(collapseId(key));
}

function setGroupCollapsed(key, collapsed) {
  const id = collapseId(key);
  if (isAutoCollapsed(key)) {
    if (collapsed) openedDoneGroups.delete(id); else openedDoneGroups.add(id);
  } else if (collapsed) collapsedGroups.add(id);
  else collapsedGroups.delete(id);
}

function toggleGroup(key, e) {
  if (e) e.stopPropagation();
  setGroupCollapsed(key, !isGroupCollapsed(key));
  saveViewState();
  render();
}

function toggleAllGroups() {
  const keys = buildGroups(getFilteredTasks()).map(g => g.key).filter(k => k !== null);
  const allCollapsed = keys.length > 0 && keys.every(k => isGroupCollapsed(k));
  keys.forEach(k => setGroupCollapsed(k, !allCollapsed));
  saveViewState();
  render();
}

function setGroupBy(mode) {
  groupBy = mode;
  saveViewState();
  render();
}

function renameGroup(oldName, e) {
  if (e) e.stopPropagation();
  if (oldName === NO_GROUP) return;
  const newName = (prompt(`Gruppe "${oldName}" umbenennen:`, oldName) || '').trim();
  if (!newName || newName === oldName) return;
  tasks.forEach(t => { if (t.group === oldName) t.group = newName; });
  if (collapsedGroups.delete(`group:${oldName}`)) collapsedGroups.add(`group:${newName}`);
  saveTasks();
  saveViewState();
  render();
  showToast(`Gruppe umbenannt: "${oldName}" ➔ "${newName}"`);
}

function addTaskToGroup(key, e) {
  if (e) e.stopPropagation();
  openTaskModal(false);
  if (groupBy === 'group') document.getElementById('taskGroup').value = key === NO_GROUP ? '' : key;
  if (groupBy === 'phase') document.getElementById('taskPhase').value = key === NO_PHASE ? '' : key;
  if (groupBy === 'status') {
    document.getElementById('taskStatus').value = key;
    syncStatusProgress();
  }
}

// Setzt das Feld, nach dem gerade gruppiert wird (Gruppe / Phase / Status)
function assignTaskToGroup(task, key) {
  if (groupBy === 'group' || groupBy === 'phase') task.quick = false;
  if (groupBy === 'group') task.group = key === NO_GROUP ? '' : key;
  else if (groupBy === 'phase') task.phase = key === NO_PHASE ? '' : key;
  else if (groupBy === 'status') setTaskStatus(task, key);
}

function populateGroupControls() {
  const names = getAllGroupNames();
  const datalist = document.getElementById('groupOptions');
  datalist.innerHTML = names.map(n => `<option value="${escapeHTML(n)}"></option>`).join('');
  const owners = [...new Set(tasks.map(t => t.owner).filter(Boolean))];
  document.getElementById('ownerOptions').innerHTML = owners.map(n => `<option value="${escapeHTML(n)}"></option>`).join('');

  const filter = document.getElementById('filterGroup');
  const current = filter.value;
  filter.innerHTML = '<option value="ALL">Alle Gruppen</option>' +
    names.map(n => `<option value="${escapeHTML(n)}">${escapeHTML(n)}</option>`).join('') +
    (tasks.some(t => !t.group) ? `<option value="${NO_GROUP}">${NO_GROUP}</option>` : '');
  filter.value = [...filter.options].some(o => o.value === current) ? current : 'ALL';

  // Phasen aus importierten Daten (z. B. "Fertigstellen") in Filter und Formular ergänzen
  const extraPhases = [...new Set(tasks.map(t => t.phase).filter(ph => ph && !PHASE_ORDER.includes(ph)))];
  const phaseFilter = document.getElementById('filterPhase');
  const phaseSelect = document.getElementById('taskPhase');
  const currentPhase = phaseFilter.value;
  phaseFilter.querySelectorAll('[data-dynamic]').forEach(o => o.remove());
  phaseSelect.querySelectorAll('[data-dynamic]').forEach(o => o.remove());
  [...extraPhases, ...(tasks.some(t => !t.phase) ? [NO_PHASE] : [])].forEach(ph => {
    phaseFilter.insertAdjacentHTML('beforeend', `<option data-dynamic value="${escapeHTML(ph)}">${escapeHTML(ph)}</option>`);
  });
  extraPhases.forEach(ph => {
    phaseSelect.insertAdjacentHTML('beforeend', `<option data-dynamic value="${escapeHTML(ph)}">${escapeHTML(ph)}</option>`);
  });
  phaseFilter.value = [...phaseFilter.options].some(o => o.value === currentPhase) ? currentPhase : 'ALL';
}

// -------------------------------------------------------------
// PROJEKTE
// -------------------------------------------------------------
async function loadProjectMenu() {
  const container = document.getElementById('projectMenu');
  if (!container) return;
  container.classList.remove('hidden');
  let projects = [];
  try {
    projects = await (await fetch('/api/projects', { cache: 'no-store' })).json();
  } catch (e) {}
  if (!projects.some(p => p.name === currentWorkspace.projectName)) projects.unshift({ name: currentWorkspace.projectName, tasks: tasks.length });
  document.getElementById('projectMenuList').innerHTML = projects.map(p => `
    <a href="?projekt=${encodeURIComponent(p.name)}" class="group w-full text-left px-3.5 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2.5 ${p.name === currentWorkspace.projectName ? 'font-semibold text-main-700 dark:text-main-400' : ''}">
      ${icon(p.name === currentWorkspace.projectName ? 'circle-check' : 'folder-open', 'w-4')}
      <span class="truncate flex-1">${escapeHTML(p.name)}</span>
      <span class="text-[10px] text-slate-400 group-hover:hidden">${p.tasks}</span>
      <button type="button" data-delete-project="${escapeHTML(p.name)}" class="hidden group-hover:flex p-0.5 rounded text-slate-400 hover:text-rose-600 dark:hover:text-rose-400" title="Projekt „${escapeHTML(p.name)}“ löschen">${icon('trash-2', 'text-[11px]')}</button>
    </a>`).join('');
  document.querySelectorAll('[data-delete-project]').forEach(btn => {
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      deleteProject(btn.dataset.deleteProject);
    };
  });
}

let projectDeleted = false;

// Projekt in den Papierkorb (daten/_papierkorb) verschieben – nach Rückfrage
async function deleteProject(name) {
  const isCurrent = name === currentWorkspace.projectName;
  let count = isCurrent ? tasks.length : null;
  if (count === null) {
    try {
      const list = await (await fetch('/api/projects', { cache: 'no-store' })).json();
      count = (list.find(p => p.name === name) || {}).tasks ?? 0;
    } catch (e) { count = 0; }
  }
  const ok = confirm(`Projekt „${name}“ wirklich löschen?\n\n${count} Aufgabe(n) samt Änderungsprotokoll werden aus der Projektliste entfernt.\nDer Ordner wird nach daten/_papierkorb verschoben und kann von dort bei Bedarf zurückgeholt werden.`);
  if (!ok) return;

  if (isCurrent) projectDeleted = true; // keine weiteren Speicherungen, sonst entstünde das Projekt neu
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(name)}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    projectDeleted = false;
    showToast(`Löschen fehlgeschlagen: ${e.message}`, 'error');
    return;
  }
  try {
    localStorage.removeItem(`project_board_server_${name}`);
    localStorage.removeItem(`project_board_server_${name}_unsaved`);
  } catch (e) {}

  if (!isCurrent) {
    showToast(`Projekt „${name}“ gelöscht (im Papierkorb)`);
    loadProjectMenu();
    return;
  }
  // zum nächsten vorhandenen Projekt wechseln, sonst ein leeres Hauptprojekt
  let next = DEFAULT_SERVER_PROJECT;
  try {
    const list = await (await fetch('/api/projects', { cache: 'no-store' })).json();
    if (list.length) next = list[0].name;
  } catch (e) {}
  location.href = `?projekt=${encodeURIComponent(next)}`;
}

function createProject() {
  const name = (prompt('Name des neuen Projekts:') || '').trim();
  if (!name) return;
  location.href = `?projekt=${encodeURIComponent(name)}`;
}

// options: { duration, actionLabel, actionIcon, onAction } – z. B. für "Rückgängig"
let toastTimer = null;
function showToast(msg, type = 'success', options = {}) {
  const toast = document.getElementById('toast');
  const toastMsg = document.getElementById('toastMessage');
  const toastIcon = document.getElementById('toastIcon');
  const toastAction = document.getElementById('toastAction');

  toastMsg.innerText = msg;
  if (type === 'error') {
    setIcon(toastIcon, 'circle-alert', 'text-rose-400');
  } else if (type === 'info') {
    setIcon(toastIcon, 'clipboard-copy', 'text-indigo-300');
  } else {
    setIcon(toastIcon, 'circle-check', 'text-emerald-400');
  }

  const hide = () => toast.classList.add('translate-y-20', 'opacity-0', 'pointer-events-none');
  if (options.onAction) {
    toastAction.innerHTML = `${options.actionIcon ? icon(options.actionIcon) : ''}${escapeHTML(options.actionLabel || 'OK')}`;
    toastAction.onclick = () => { hide(); options.onAction(); };
    toastAction.classList.remove('hidden');
  } else {
    toastAction.classList.add('hidden');
    toastAction.onclick = null;
  }

  toast.classList.remove('translate-y-20', 'opacity-0', 'pointer-events-none');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, options.duration || (options.onAction ? 8000 : 2600));
}

function getFilteredTasks() {
  const query = document.getElementById('filterSearch').value.toLowerCase().trim();
  const phase = document.getElementById('filterPhase').value;
  const priority = document.getElementById('filterPriority').value;
  const status = document.getElementById('filterStatus').value;
  const group = document.getElementById('filterGroup').value;

  return tasks.filter(t => {
    const matchesQuery = !query ||
      t.title.toLowerCase().includes(query) ||
      (t.group && t.group.toLowerCase().includes(query)) ||
      (t.owner && t.owner.toLowerCase().includes(query)) ||
      (t.notes && t.notes.toLowerCase().includes(query)) ||
      (t.nextAction && t.nextAction.toLowerCase().includes(query));
    const matchesPhase = phase === 'ALL' || (t.phase || NO_PHASE) === phase;
    const matchesPriority = priority === 'ALL' || t.priority === priority;
    const matchesStatus = status === 'ALL' || t.status === status;
    const matchesGroup = group === 'ALL' || (t.group || NO_GROUP) === group;

    const matchesInbox = !inboxOnly || isInboxTask(t);

    return (!onlyOpen || !isClosed(t)) && matchesQuery && matchesPhase && matchesPriority && matchesStatus && matchesGroup && matchesInbox;
  });
}

function applyFilters() {
  render();
}

function resetFilters() {
  document.getElementById('filterSearch').value = '';
  document.getElementById('filterPhase').value = 'ALL';
  document.getElementById('filterPriority').value = 'ALL';
  document.getElementById('filterStatus').value = 'ALL';
  document.getElementById('filterGroup').value = 'ALL';
  render();
}

function updateMetrics() {
  const total = tasks.length;
  const inProgress = tasks.filter(t => t.status === 'In Arbeit').length;
  const blocked = tasks.filter(t => t.status === 'Blockiert').length;
  const done = tasks.filter(t => t.status === 'Erledigt').length;
  const highOpen = tasks.filter(t => t.priority === 'Hoch' && !isClosed(t)).length;

  const avgProgress = total === 0 ? 0 : Math.round(tasks.reduce((acc, t) => acc + (t.progress || 0), 0) / total);

  document.getElementById('statTotal').innerText = total;
  document.getElementById('statInProgress').innerText = inProgress;
  document.getElementById('statBlocked').innerText = blocked;
  document.getElementById('statDone').innerText = done;

  document.getElementById('statPercentText').innerText = `${avgProgress}%`;
  document.getElementById('statProgressBar').style.width = `${avgProgress}%`;
  document.getElementById('statProgressRatio').innerText = `${done} von ${total} fertig`;
  document.getElementById('statHighPriorityOpen').innerText = `${highOpen} Prio-Hoch offen`;
}

function getPriorityBadge(prio) {
  if (prio === 'Hoch') {
    return `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/30 flex items-center gap-1 w-max"><svg class="icon text-[10px]" aria-hidden="true"><use href="#i-chevrons-up"></use></svg> Hoch</span>`;
  } else if (prio === 'Mittel') {
    return `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/30 flex items-center gap-1 w-max"><svg class="icon text-[10px]" aria-hidden="true"><use href="#i-chevron-up"></use></svg> Mittel</span>`;
  }
  return `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-200 dark:bg-slate-700/40 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-600/40 flex items-center gap-1 w-max"><svg class="icon text-[10px]" aria-hidden="true"><use href="#i-minus"></use></svg> Niedrig</span>`;
}

function getGroupBadge(group) {
  const color = getGroupColor(group);
  return `<span class="px-2 py-0.5 rounded-lg text-[10px] font-semibold border flex items-center gap-1 w-max" style="color:${color}; border-color:${color}66; background:${color}14;"><svg class="icon text-[9px]" aria-hidden="true"><use href="#i-group"></use></svg>${escapeHTML(group)}</span>`;
}

// Vorgänger-Chip mit Zustand der Abhängigkeit (freigegeben / wartet / Konflikt)
function getDependencyChip(pred, task, removable = false) {
  const state = getDependencyState(pred, task);
  const cls = {
    done: 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/25',
    wait: 'text-indigo-700 dark:text-indigo-300 bg-indigo-500/10 border-indigo-500/25',
    conflict: 'text-rose-700 dark:text-rose-300 bg-rose-500/10 border-rose-500/30'
  }[state];
  const iconName = { done: 'circle-check', wait: 'hourglass', conflict: 'triangle-alert' }[state];
  const prefix = { done: 'Freigegeben nach', wait: 'Wartet auf', conflict: 'Konflikt mit' }[state];
  return `
    <div class="text-[10px] ${cls} border px-2 py-0.5 rounded-md flex items-center gap-1.5 max-w-full" title="${prefix}: ${escapeHTML(pred.title)} (Ende ${formatDate(pred.endDate)})">
      ${icon(iconName, 'text-[9px] flex-shrink-0')}
      <span class="truncate">${prefix}: ${escapeHTML(pred.title)}</span>
      ${removable ? `<button onclick="removeDependency('${task.id}', '${pred.id}', event)" class="ml-auto hover:text-rose-500 p-0.5 opacity-60 hover:opacity-100" title="Verknüpfung aufheben"><svg class="icon text-[9px]" aria-hidden="true"><use href="#i-x"></use></svg></button>` : ''}
    </div>`;
}

function getPhaseBadge(phase) {
  if (!phase) return '';
  return `<span class="px-2 py-0.5 rounded-lg text-[10px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700/80">${escapeHTML(phase || 'Konzept')}</span>`;
}

function escapeHTML(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(dateStr) {
  if (!dateStr) return '<span class="text-slate-400 dark:text-slate-600">-</span>';
  try {
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      return `${parts[2]}.${parts[1]}.${parts[0]}`;
    }
  } catch (e) {}
  return dateStr;
}
