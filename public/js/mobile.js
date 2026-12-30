// Aus der Handy-App: Liste nach Fälligkeit, Fortschritt direkt antippen, Leiste unten, „Nur offene“
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

const ONLY_OPEN_KEY = `${STORAGE_KEY}_nur_offene`;
const PROGRESS_STEPS = [0, 10, 25, 50, 75, 90, 100];
const LIST_SECTIONS = [
  { key: 'overdue', title: 'Überfällig', cls: 'text-rose-600 dark:text-rose-400' },
  { key: 'today', title: 'Heute dran', cls: 'text-main-700 dark:text-main-400' },
  { key: 'upcoming', title: 'Kommt noch', cls: 'text-slate-700 dark:text-slate-300' },
  { key: 'closed', title: 'Abgeschlossen', cls: 'text-slate-500 dark:text-slate-400' }
];
let progressTaskId = null; // Aufgabe, deren Fortschrittsauswahl gerade offen ist
let showClosedInList = false;

function initMobile() {
  document.getElementById('listContent').addEventListener('click', onListClick);
  initTaskInfo();
  if (!IS_MOBILE_APP) return;
  try { onlyOpen = localStorage.getItem(ONLY_OPEN_KEY) === 'true'; } catch (e) {}
  updateOnlyOpenButton();
  window.addEventListener('resize', onMobileResize);
  initProjectSwitch();
  // Menü als ganze Seite: raus aus der Kopfzeile, sonst bleibt es an deren Höhe gebunden
  document.getElementById('taskModal').before(document.getElementById('dropdownMenu'));
}

// -------------------------------------------------------------
// PROJEKT WECHSELN: Name antippen = nächstes Projekt, gedrückt halten = Liste
// -------------------------------------------------------------
const PROJECT_HOLD_MS = 500;
const SWITCH_SYNC_MS = 2000;
const SWITCH_KEY = 'project_board_switched'; // Ansicht, die nach dem Wechsel wieder offen sein soll
let switchedProject = false;

function initProjectSwitch() {
  const title = document.getElementById('projectHeaderTitle');
  title.setAttribute('role', 'button');
  title.setAttribute('aria-label', `Projekt ${currentWorkspace.projectName}: tippen für das nächste, halten für die Liste`);
  let timer = null;
  let held = false;
  const stop = () => { clearTimeout(timer); timer = null; };
  title.addEventListener('pointerdown', () => {
    held = false;
    stop();
    timer = setTimeout(() => { held = true; openProjectPick(); }, PROJECT_HOLD_MS);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(type => title.addEventListener(type, stop));
  // das Loslassen nach dem Halten ist kein Tippen: der Klick träfe sonst die gerade geöffnete Liste und schlösse sie
  title.addEventListener('pointerup', () => {
    if (!held) return;
    const swallow = e => { e.stopPropagation(); e.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 50);
  });
  title.addEventListener('contextmenu', e => e.preventDefault());
  title.addEventListener('click', () => {
    if (held) return;
    if (currentView === 'projects') openProjectPick(); else openNextProject();
  });
}

async function fetchProjects() {
  try {
    return await (await fetch('/api/projects', { cache: 'no-store' })).json();
  } catch (e) {
    return [];
  }
}

function openProject(name) {
  if (name === currentWorkspace.projectName) {
    closeProjectPick();
    if (currentView === 'projects') switchView('gantt');
    return;
  }
  try { sessionStorage.setItem(SWITCH_KEY, currentView === 'projects' ? 'gantt' : currentView); } catch (e) {}
  location.href = `?projekt=${encodeURIComponent(name)}`;
}

async function openNextProject() {
  const names = (await fetchProjects()).map(p => p.name);
  const next = names[(names.indexOf(currentWorkspace.projectName) + 1) % names.length];
  if (!next || next === currentWorkspace.projectName) showToast('Es gibt noch kein weiteres Projekt');
  else openProject(next);
}

async function openProjectPick() {
  const projects = await fetchProjects();
  const list = document.getElementById('projectPickList');
  const all = currentView === 'projects';
  list.innerHTML = `<button type="button" data-all-projects ${all ? 'aria-current="true"' : ''} class="w-full text-left px-4 py-3.5 flex items-center gap-3 text-sm border-b border-slate-100 dark:border-slate-800 ${all ? 'font-semibold text-main-700 dark:text-main-400' : 'text-slate-800 dark:text-slate-200'}">${icon('layers', 'w-4')}<span class="flex-1">Alle Projekte im Gantt</span></button>` + projects.map(p => {
    const current = !all && p.name === currentWorkspace.projectName;
    return `<button type="button" data-project="${escapeHTML(p.name)}" ${current ? 'aria-current="true"' : ''} class="w-full text-left px-4 py-3.5 flex items-center gap-3 text-sm ${current ? 'font-semibold text-main-700 dark:text-main-400' : 'text-slate-800 dark:text-slate-200'}">
      ${icon(current ? 'circle-check' : 'folder-open', 'w-4')}<span class="truncate flex-1">${escapeHTML(p.name)}</span><span class="text-xs text-slate-400">${p.tasks}</span></button>`;
  }).join('');
  list.querySelectorAll('[data-project]').forEach(b => { b.onclick = () => openProject(b.dataset.project); });
  list.querySelector('[data-all-projects]').onclick = () => { closeProjectPick(); if (!all) switchView('projects'); };
  document.getElementById('projectPickModal').classList.remove('hidden');
}

function closeProjectPick() {
  document.getElementById('projectPickModal').classList.add('hidden');
}

// Beim Start nach einem Wechsel: gemerkte Ansicht (sonst null)
function takeSwitchedView() {
  if (!IS_MOBILE_APP) return null;
  try {
    const view = sessionStorage.getItem(SWITCH_KEY);
    sessionStorage.removeItem(SWITCH_KEY);
    switchedProject = !!view;
    return view;
  } catch (e) { return null; }
}

// Abgleich 2 Sekunden nach dem Wechsel. Wer schneller weitertippt, lädt neu und startet die Wartezeit von vorn.
function syncAfterSwitch() {
  if (switchedProject && syncStatus.signedIn) setTimeout(() => syncAction('run'), SWITCH_SYNC_MS);
  switchedProject = false;
}

// -------------------------------------------------------------
// GANTT IM QUERFORMAT: ganze Seite, alle Leisten weg
// -------------------------------------------------------------
let ganttBarsWanted = false; // mit der Zurück-Geste zurückgeholt, gilt bis zum nächsten Drehen
let wasLandscape = false;

// Maße des Bildschirms, nicht des Fensters: die Tastatur macht das Fenster niedriger. Tablets behalten ihre Leisten.
function isPhoneLandscape() {
  return screen.width > screen.height && screen.height < 600;
}

function updateGanttFull() {
  if (!IS_MOBILE_APP) return;
  const landscape = isPhoneLandscape();
  if (landscape !== wasLandscape) ganttBarsWanted = false;
  wasLandscape = landscape;
  const full = landscape && isTimelineView() && !ganttBarsWanted;
  if (document.documentElement.classList.toggle('gantt-full', full) === lastGanttFull) return;
  lastGanttFull = full;
  if (window.chrome && window.chrome.webview) window.chrome.webview.postMessage({ type: 'fullscreen', on: full });
}
let lastGanttFull = false;

// Gedreht: neu zeichnen, damit die ganze Breite genutzt wird. Datum am linken Rand und Zeile bleiben (keepScroll).
function onMobileResize() {
  updateGanttFull();
  if (!isTimelineView() || isGanttDragging()) return;
  const wrapper = document.getElementById(`${currentView}TimelineWrapper`);
  if (wrapper.style.getPropertyValue('--gantt-view') !== `${wrapper.clientWidth}px`) render();
}

// Zurück-Geste im ganzseitigen Gantt: Leisten wieder zeigen
function leaveGanttFull() {
  if (!lastGanttFull) return false;
  ganttBarsWanted = true;
  updateGanttFull();
  render();
  return true;
}

// -------------------------------------------------------------
// NUR OFFENE
// -------------------------------------------------------------
function toggleOnlyOpen() {
  onlyOpen = !onlyOpen;
  try { localStorage.setItem(ONLY_OPEN_KEY, String(onlyOpen)); } catch (e) {}
  updateOnlyOpenButton();
  render();
}

function updateOnlyOpenButton() {
  const btn = document.getElementById('btnOnlyOpen');
  btn.setAttribute('aria-pressed', String(onlyOpen));
  btn.classList.toggle('plan-toggle-on', onlyOpen);
}

// -------------------------------------------------------------
// LISTE
// -------------------------------------------------------------
// Verlängerte Aufgaben zählen nach ihrem ursprünglichen Ende als überfällig
function listSectionOf(t, today = dayKey(new Date())) {
  if (isClosed(t)) return 'closed';
  if (getDaysOverOriginal(t, today) > 0) return 'overdue';
  return t.startDate <= today ? 'today' : 'upcoming';
}

function buildListSections(list, today = dayKey(new Date())) {
  const due = t => t.originalEndDate || t.endDate;
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const order = {
    overdue: (a, b) => compare(due(a), due(b)),
    today: (a, b) => compare(due(a), due(b)),
    upcoming: (a, b) => compare(a.startDate, b.startDate) || compare(a.endDate, b.endDate),
    closed: (a, b) => compare(b.endDate, a.endDate)
  };
  return LIST_SECTIONS
    .map(s => ({ ...s, tasks: list.filter(t => listSectionOf(t, today) === s.key).sort(order[s.key]) }))
    .filter(s => s.tasks.length);
}

function shortDate(key) {
  const [, m, d] = key.split('-');
  return `${d}.${m}.`;
}

function listDueText(t, section, today = dayKey(new Date())) {
  if (section === 'closed') return `Ende ${shortDate(t.endDate)}`;
  if (section === 'upcoming') return t.milestone ? `am ${shortDate(t.endDate)}` : `${shortDate(t.startDate)} – ${shortDate(t.endDate)}`;
  const over = getDaysOverOriginal(t, today);
  if (over) return `seit ${over} ${over === 1 ? 'Tag' : 'Tagen'} überfällig`;
  const left = dayDiff(today, t.originalEndDate || t.endDate);
  if (left === 0) return 'heute fällig';
  return left === 1 ? 'morgen fällig' : `bis ${shortDate(t.endDate)}`;
}

// -------------------------------------------------------------
// GANTT (Handy und PC): Symbole statt Statustext, Balken antippen zeigt die Angaben
// -------------------------------------------------------------
const STATUS_ICONS = {
  'Offen': ['circle', 'text-slate-500 dark:text-slate-400'],
  'In Arbeit': ['circle-play', 'text-main-600 dark:text-main-400'],
  'Im Testen': ['flask-conical', 'text-violet-600 dark:text-violet-400'],
  'Blockiert': ['ban', 'text-rose-600 dark:text-rose-400'],
  'Erledigt': ['circle-check', 'text-emerald-600 dark:text-emerald-400'],
  'Abgebrochen': ['x', 'text-slate-500 dark:text-slate-400']
};

function statusIcon(status, note = '') {
  const [name, cls] = STATUS_ICONS[status] || STATUS_ICONS.Offen;
  return `<span role="img" aria-label="${escapeHTML(status)}" title="${escapeHTML(note ? `${status}: ${note}` : status)}" class="gantt-status ${cls}">${icon(name)}</span>`;
}

// Angaben zur Aufgabe: am Handy ein Blatt von unten, am PC ein Fenster in der Mitte
let taskInfoOpen = null; // öffnet die gezeigte Aufgabe im Editor

function taskInfoHtml(t, today = dayKey(new Date())) {
  const week = day => getWeekNumber(new Date(`${day}T12:00:00`));
  const [from, to] = [week(t.startDate), week(t.endDate)];
  const single = t.milestone || t.startDate === t.endDate;
  const over = isClosed(t) ? 0 : getDaysOverOriginal(t, today);
  const row = (label, value, cls = '') => value ? `<div><dt>${label}</dt><dd class="${cls}">${escapeHTML(value)}</dd></div>` : '';
  return `
    <h3 id="taskInfoTitle">${escapeHTML(t.title)}</h3>
    <div class="task-info-status">${statusIcon(t.status)}<span>${escapeHTML(t.status)}</span><b>${t.progress || 0} %</b></div>
    <div class="task-info-track"><span style="width:${t.progress || 0}%"></span></div>
    <dl>
      ${row(t.milestone ? 'Meilenstein' : 'Termin', single ? formatDate(t.endDate) : `${formatDate(t.startDate)} – ${formatDate(t.endDate)}`)}
      ${row('Kalenderwoche', single || from === to ? `KW ${to}` : `KW ${from}–${to}`)}
      ${row('Verzug', over ? `seit ${over} ${over === 1 ? 'Tag' : 'Tagen'} überfällig` : '', 'text-rose-600 dark:text-rose-400')}
      ${row('Gruppe', t.group)}
      ${row('Verantwortlich', t.owner)}
      ${row('Nächster Schritt', isClosed(t) ? '' : t.nextAction)}
    </dl>`;
}

function showTaskInfo(t, onOpen) {
  taskInfoOpen = onOpen;
  document.getElementById('taskInfoBody').innerHTML = taskInfoHtml(t);
  document.getElementById('taskInfoBody').scrollTop = 0;
  document.getElementById('taskInfoSheet').style.transform = '';
  document.getElementById('taskInfoModal').classList.remove('hidden');
}

function closeTaskInfo() {
  document.getElementById('taskInfoModal').classList.add('hidden');
}

function openTaskInfo() {
  closeTaskInfo();
  if (taskInfoOpen) taskInfoOpen();
}

// Am Griff nach unten ziehen schließt das Blatt
function initTaskInfo() {
  const sheet = document.getElementById('taskInfoSheet');
  const handle = document.getElementById('taskInfoHandle');
  let startY = null;
  const moved = e => Math.max(0, e.clientY - startY);
  handle.addEventListener('pointerdown', e => { startY = e.clientY; handle.setPointerCapture(e.pointerId); });
  handle.addEventListener('pointermove', e => { if (startY !== null) sheet.style.transform = `translateY(${moved(e)}px)`; });
  const end = e => {
    if (startY === null) return;
    const close = e.type === 'pointerup' && moved(e) > 60;
    startY = null;
    sheet.style.transform = '';
    if (close) closeTaskInfo();
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

// Balken im Gantt; Name und linke Spalte öffnen weiter den Editor
function onGanttBarTap(id, e) {
  if (linkingPredecessorId) { handleTaskClickInGantt(id, e); return; }
  e.stopPropagation();
  const task = getTask(id);
  if (task) showTaskInfo(task, () => editTask(id));
}

function renderList(filteredTasks) {
  const today = dayKey(new Date());
  const sections = buildListSections(filteredTasks, today);
  const el = document.getElementById('listContent');
  if (!sections.length) {
    el.innerHTML = `<div class="py-16 text-center text-sm text-slate-500 dark:text-slate-400">${tasks.length ? 'Keine passenden Aufgaben' : 'Noch keine Aufgaben. Mit + legst du die erste an.'}</div>`;
    return;
  }
  el.innerHTML = sections.map(s => {
    const collapsed = s.key === 'closed' && !showClosedInList;
    const head = `<span>${s.title}</span><span class="list-count">${s.tasks.length}</span>`;
    return `
      <section>
        <h2 class="list-head ${s.cls}">${s.key === 'closed'
          ? `<button type="button" data-toggle-closed aria-expanded="${!collapsed}" class="flex items-center gap-2 w-full py-2">${head}${icon(collapsed ? 'chevron-down' : 'chevron-up', 'ml-auto')}</button>`
          : head}</h2>
        ${collapsed ? '' : s.tasks.map(t => renderListTask(t, s.key, today)).join('')}
      </section>`;
  }).join('');
}

function renderListTask(t, section, today) {
  const id = escapeHTML(t.id);
  const progress = t.progress || 0;
  const open = progressTaskId === t.id;
  const conflict = getPredecessors(t).some(p => getDependencyState(p, t) === 'conflict');
  const waiting = !isClosed(t) && getPredecessors(t).some(p => !isClosed(p));
  const meta = [
    `<span class="flex-shrink-0 ${section === 'overdue' ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''}">${listDueText(t, section, today)}</span>`,
    t.owner ? `<span class="flex-shrink-0">${icon('user', 'text-[10px]')} ${escapeHTML(t.owner)}</span>` : '',
    `<span class="flex-shrink-0 ${t.status === 'Blockiert' ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''}">${escapeHTML(t.status)}</span>`,
    getAttachmentBadge(t),
    t.group ? `<span class="truncate" style="color:${getListGroupColor(t.group)}">${escapeHTML(t.group)}</span>` : ''
  ].filter(Boolean).join('<span class="flex-shrink-0 opacity-50">·</span>');
  return `
    <article class="list-task" data-list-task="${id}" style="border-left-color:${t.group ? getListGroupColor(t.group) : '#94a3b8'}">
      <div class="flex items-stretch">
        <button type="button" data-open-task class="flex-1 min-w-0 text-left py-2.5 pl-3 pr-2">
          <span class="list-title ${isClosed(t) ? 'opacity-60' : ''} ${t.status === 'Abgebrochen' ? 'line-through' : ''}">${t.milestone ? '<span class="inline-block w-2 h-2 rotate-45 bg-amber-500 mr-1.5 align-middle"></span>' : ''}${escapeHTML(t.title)}${conflict ? ` ${icon('triangle-alert', 'text-rose-500 text-xs')}` : waiting ? ` ${icon('hourglass', 'text-indigo-500 dark:text-indigo-400 text-xs')}` : ''}</span>
          <span class="flex flex-wrap items-center gap-x-1.5 mt-1 text-[11px] text-slate-500 dark:text-slate-400 min-w-0">${meta}</span>
        </button>
        <button type="button" data-open-progress aria-expanded="${open}" aria-label="Fortschritt ${progress} %, ändern" class="list-progress">
          <span>${progress}%</span>
          <span class="list-progress-track"><span style="width:${progress}%"></span></span>
        </button>
      </div>
      ${open ? `<div class="list-steps">${PROGRESS_STEPS.map(v => `<button type="button" data-progress="${v}" class="${v === progress ? 'active' : ''}">${v === 100 ? 'Fertig' : v}</button>`).join('')}</div>` : ''}
    </article>`;
}

// Farbe der Gruppe, unabhängig davon, wonach das Gantt gerade gruppiert ist
function getListGroupColor(group) {
  let h = 0;
  for (let i = 0; i < group.length; i++) h = (h * 31 + group.charCodeAt(i)) >>> 0;
  return GROUP_COLORS[h % GROUP_COLORS.length];
}

function onListClick(e) {
  if (e.target.closest('[data-toggle-closed]')) {
    showClosedInList = !showClosedInList;
    render();
    return;
  }
  const row = e.target.closest('[data-list-task]');
  if (!row) return;
  const id = row.dataset.listTask;
  const step = e.target.closest('[data-progress]');
  if (step) setTaskProgress(id, Number(step.dataset.progress));
  else if (e.target.closest('[data-open-progress]')) {
    progressTaskId = progressTaskId === id ? null : id;
    render();
  } else if (e.target.closest('[data-open-task]')) editTask(id);
}

// Fortschritt setzen und den Status passend mitführen (blockiert und abgebrochen bleiben, bis man sie selbst ändert)
function applyTaskProgress(task, value) {
  task.progress = value;
  if (task.status === 'Abgebrochen') return;
  if (value === 100) setTaskStatus(task, 'Erledigt');
  else if (task.status === 'Erledigt' || (task.status === 'Offen' && value > 0)) setTaskStatus(task, 'In Arbeit');
  task.progress = value;
}

function setTaskProgress(id, value) {
  const task = getTask(id);
  progressTaskId = null;
  if (!task || (task.progress || 0) === value) { render(); return; }
  const before = task.status;
  applyTaskProgress(task, value);
  task.updatedAt = new Date().toISOString();
  saveTasks();
  render();
  showToast(`„${task.title}“: ${value} %${task.status !== before ? `, jetzt „${task.status}“` : ''}`, 'success', undoOption());
}
