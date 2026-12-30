// Alle Projekte auf einer Zeitachse: eine Zeile je Projekt, aufklappbar zu den Aufgaben. Liest die anderen Projekte nur.
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

const PROJECTS_ZOOM_KEY = `project_board_projects_zoom${IS_MOBILE_APP ? '_handy' : ''}`;
const PROJECTS_EXPANDED_KEY = 'project_board_projects_expanded';
const OPEN_TASK_KEY = 'project_board_open_task'; // Aufgabe, die nach dem Projektwechsel aufgehen soll
const projectRowHeight = () => (IS_MOBILE_APP ? 36 + nameLineH : 56);
const projectTaskHeight = () => (IS_MOBILE_APP ? rowHeight() : 40);
// Was heute wichtig ist: Hinweise in den Zeilen und Filter in der Leiste
const PROJECT_FLAGS = [
  { key: 'overdue', label: 'überfällig', icon: 'clock-alert', cls: 'text-rose-600 dark:text-rose-400', match: (t, today) => getDaysOverOriginal(t, today) > 0 },
  { key: 'today', label: 'heute fällig', icon: 'calendar-days', cls: 'text-main-700 dark:text-main-400', match: (t, today) => !isClosed(t) && (t.originalEndDate || t.endDate) === today },
  { key: 'blocked', label: 'blockiert', icon: 'ban', cls: 'text-amber-700 dark:text-amber-400', match: t => t.status === 'Blockiert' }
];

let projectsData = null; // Antwort von /api/overview, null = noch nicht geladen
let projectsError = '';
let projectsFilter = null; // key aus PROJECT_FLAGS
let projectsExpanded = new Set();
let projectsClosedShown = new Set(); // Projekte, deren abgeschlossene Aufgaben gerade zu sehen sind
let projectsDayWidth = ZOOM_PRESETS.month;
let projectsMinDate = null;
let projectsScrollPending = false;
let viewBeforeProjects = null;

function initProjects() {
  try {
    const zoom = parseFloat(localStorage.getItem(PROJECTS_ZOOM_KEY));
    if (zoom >= ZOOM_MIN && zoom <= ZOOM_MAX) projectsDayWidth = zoom;
    projectsExpanded = new Set(JSON.parse(localStorage.getItem(PROJECTS_EXPANDED_KEY) || '[]'));
  } catch (e) {}
  document.getElementById('btnViewProjects').classList.toggle('hidden', !SERVER_MODE);
  initTimelineScrollSync('projects');
  bindTimelineZoom(document.getElementById('projectsTimelineWrapper'), () => projectsDayWidth, setProjectsZoom);
  document.getElementById('projectsView').addEventListener('click', onProjectsClick);
}

// Ansichten mit Zeitachse
function isTimelineView() {
  return currentView === 'gantt' || currentView === 'projects';
}

// Von switchView: Knöpfe des einzelnen Projekts ausblenden, Titel anpassen
function showProjectsMode(on, before) {
  if (on && before !== 'projects') viewBeforeProjects = before;
  document.documentElement.classList.toggle('projects-open', on);
  document.getElementById('projectHeaderTitle').innerText = on ? 'Alle Projekte' : currentWorkspace.projectName;
}

function openProjects() {
  projectsScrollPending = true;
  refreshProjects();
}

// Zurück-Geste am Handy
function leaveProjects() {
  if (currentView !== 'projects') return false;
  switchView(viewBeforeProjects || 'list');
  return true;
}

async function refreshProjects() {
  if (currentView !== 'projects') return;
  let data = null;
  try {
    const res = await fetch('/api/overview', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()).map(p => ({ ...p, tasks: p.tasks.map(normalizeTask) }));
    projectsError = '';
  } catch (e) {
    projectsError = e.message;
  }
  if (data) projectsData = data;
  if (currentView === 'projects') render();
}

// -------------------------------------------------------------
// ZUSAMMENFASSEN
// -------------------------------------------------------------
// Kennzahlen je Projekt. Abgebrochenes zählt nicht zum Fortschritt, sonst würde ein Projekt damit nie fertig.
function summarizeProject(project, today = dayKey(new Date())) {
  const list = project.tasks;
  const counted = list.filter(t => t.status !== 'Abgebrochen');
  const relevant = counted.length ? counted : list;
  const done = list.length > 0 && list.every(isClosed);
  const keys = field => relevant.map(t => t[field]).filter(Boolean).sort();
  return {
    ...project,
    done,
    progress: done ? 100 : getGroupProgress(relevant),
    closedCount: relevant.filter(isClosed).length,
    count: relevant.length,
    start: keys('startDate')[0] || null,
    end: keys('endDate').pop() || null,
    flags: Object.fromEntries(PROJECT_FLAGS.map(f => [f.key, list.filter(t => f.match(t, today)).length]))
  };
}

// Reihenfolge wie bei den Gruppen: wenig Fortschritt oben, dann fertige, leere Projekte ganz unten
function buildProjectRows(projects, filter = null, today = dayKey(new Date())) {
  const rank = p => (p.tasks.length ? (p.done ? 1 : 0) : 2);
  return projects.map(p => summarizeProject(p, today))
    .filter(p => !filter || p.flags[filter] > 0)
    .sort((a, b) => rank(a) - rank(b) || a.progress - b.progress);
}

// Das offene Projekt kommt aus dem Speicher, dort ist auch gerade erst Geändertes schon drin
function getAllProjects() {
  const current = { name: currentWorkspace.projectName, tasks };
  const list = (projectsData || []).map(p => (p.name === current.name && !p.error ? current : p));
  if (projectsData && tasks.length && !list.some(p => p.name === current.name)) list.push(current);
  return list;
}

// -------------------------------------------------------------
// ZEICHNEN
// -------------------------------------------------------------
function projectFlagChips(flags) {
  return PROJECT_FLAGS.filter(f => flags[f.key]).map(f =>
    `<span class="projects-chip ${f.cls}" title="${flags[f.key]} ${f.label}">${icon(f.icon)}${flags[f.key]}${IS_MOBILE_APP ? `<span class="sr-only"> ${f.label}</span>` : ` ${f.label}`}</span>`).join('');
}

function renderProjectsFilter(all) {
  const sum = key => all.reduce((n, p) => n + p.flags[key], 0);
  document.getElementById('projectsFilter').innerHTML = PROJECT_FLAGS.map(f => {
    const n = sum(f.key);
    const on = projectsFilter === f.key;
    return `<button type="button" data-projects-filter="${f.key}" aria-pressed="${on}" ${n || on ? '' : 'disabled'} title="Nur diese Aufgaben zeigen"
      class="px-2 py-1 rounded-lg border flex items-center gap-1 whitespace-nowrap transition ${on ? 'bg-main-600 border-main-600 text-white' : `bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 ${n ? f.cls : 'text-slate-500 dark:text-slate-400'}`}">${icon(f.icon, 'text-[10px]')}<b>${n}</b> ${f.label}</button>`;
  }).join('');
}

function renderProjects() {
  const wrapper = document.getElementById('projectsTimelineWrapper');
  const labels = document.getElementById('projectsLabelList');
  const rows = document.getElementById('projectsBodyRows');
  const headerRow = document.getElementById('projectsHeaderRow');
  const todayIndicator = document.getElementById('projectsTodayIndicator');
  const compact = IS_MOBILE_APP;
  const isDark = document.documentElement.classList.contains('dark');
  const today = dayKey(new Date());
  const all = buildProjectRows(getAllProjects(), null, today);
  const list = projectsFilter ? all.filter(p => p.flags[projectsFilter]) : all;

  markZoomPreset(document.getElementById('projectsView'), projectsDayWidth);
  renderProjectsFilter(all);
  wrapper.style.setProperty('--gantt-view', `${wrapper.clientWidth}px`);
  labels.innerHTML = '';
  rows.innerHTML = '';
  headerRow.innerHTML = '';

  if (!list.length) {
    const text = !projectsData ? (projectsError ? `Die Projekte lassen sich gerade nicht laden (${projectsError})` : 'Projekte werden geladen …')
      : projectsFilter ? 'Dazu gibt es keine Aufgaben mehr' : 'Noch keine Projekte';
    rows.innerHTML = `<div class="p-4 text-xs text-slate-500 dark:text-slate-400" style="width:${wrapper.clientWidth}px">${escapeHTML(text)}</div>`;
    document.getElementById('projectsInnerTimeline').style.width = '';
    todayIndicator.classList.add('hidden');
    projectsMinDate = null;
    return;
  }

  const starts = list.map(p => p.start).filter(Boolean).sort();
  const ends = list.map(p => p.end).filter(Boolean).sort();
  const { minDate, totalTimelineWidth, spanPx } = drawTimeline(
    { wrapper, inner: document.getElementById('projectsInnerTimeline'), headerRow, todayIndicator, dayWidth: projectsDayWidth, compact },
    new Date(starts[0] || today), new Date(ends[ends.length - 1] || today));
  projectsMinDate = minDate;

  const nameLine = (left, html) => `<div class="gantt-name-line"><span style="width:${left}px"></span><div class="gantt-name">${html}</div></div>`;
  const addRow = (height, cls, labelHtml, rowHtml, data) => {
    const label = document.createElement('div');
    label.className = `flex items-center justify-between gap-2 px-3 text-xs border-b border-slate-200 dark:border-slate-800/60 cursor-pointer ${cls}`;
    const row = document.createElement('div');
    row.className = `relative border-b border-slate-200 dark:border-slate-800/60 cursor-pointer ${cls}`;
    row.style.width = `${totalTimelineWidth}px`;
    [label, row].forEach(el => { el.style.height = `${height}px`; Object.assign(el.dataset, data); });
    label.innerHTML = labelHtml;
    row.innerHTML = rowHtml;
    labels.appendChild(label);
    rows.appendChild(row);
    return label;
  };

  list.forEach(p => {
    const name = escapeHTML(p.name);
    const color = p.done || !p.count ? '#7c8a9e' : getListGroupColor(p.name);
    const expanded = !!projectsFilter || projectsExpanded.has(p.name);
    const chips = projectFlagChips(p.flags);
    const note = p.error ? 'nicht lesbar' : p.count ? '' : 'noch keine Aufgaben';
    const openLink = `<button type="button" data-open-project class="projects-open-link group" title="Projekt „${name}“ öffnen">
      <b class="truncate font-semibold ${p.done ? 'text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-slate-100'} group-hover:underline">${name}</b>${icon('arrow-right', 'text-[10px] text-slate-500 dark:text-slate-400 flex-shrink-0')}</button>`;
    const chevron = `<button type="button" data-toggle-project aria-expanded="${expanded}" aria-label="Aufgaben von „${name}“ ${expanded ? 'zuklappen' : 'aufklappen'}" class="p-1 -ml-1 flex-shrink-0 text-slate-500 dark:text-slate-400 ${p.count ? '' : 'invisible'}">${icon(expanded ? 'chevron-down' : 'chevron-right', 'text-xs')}</button>`;
    const pct = `<span class="text-[11px] font-mono font-semibold flex-shrink-0 text-slate-700 dark:text-slate-300">${p.count ? `${p.progress}%` : '–'}</span>`;
    const span = p.start && p.end ? spanPx(p.start, p.end) : null;
    const bar = !span ? '' : `
      <div class="absolute rounded-md overflow-hidden" title="${name}: ${formatDate(p.start)} – ${formatDate(p.end)}, ${p.progress} %, ${p.closedCount} von ${p.count} abgeschlossen"
           style="left:${span.left}px; width:${span.width}px; top:${compact ? nameLineH + 10 : 17}px; height:${compact ? 16 : 22}px; background:${color}33; border:1px solid ${color};">
        <div class="h-full" style="width:${p.progress}%; background:${color}; opacity:0.85;"></div>
      </div>`;
    addRow(projectRowHeight(), 'bg-slate-50 dark:bg-slate-900/40',
      compact ? `${chevron}${pct}` : `
        <div class="flex items-center gap-1.5 min-w-0">${chevron}
          <div class="min-w-0">
            <div class="flex items-center gap-2 min-w-0">${openLink}<span class="text-[10px] text-slate-500 dark:text-slate-400 flex-shrink-0" title="${p.closedCount} von ${p.count} abgeschlossen">${p.closedCount}/${p.count}</span></div>
            <div class="flex items-center gap-2.5 h-4 mt-0.5 overflow-hidden text-[11px] text-slate-500 dark:text-slate-400">${chips || note}</div>
          </div>
        </div>${pct}`,
      `${compact ? nameLine(span ? span.left : 0, `${openLink}${chips}${note ? `<span class="gantt-name-meta">${note}</span>` : ''}`) : ''}${bar}`,
      { project: p.name });
    if (!expanded) return;

    const flag = PROJECT_FLAGS.find(f => f.key === projectsFilter);
    const sections = buildListSections(flag ? p.tasks.filter(t => flag.match(t, today)) : p.tasks, today);
    const showClosed = projectsClosedShown.has(p.name);
    sections.forEach(section => {
      if (section.key === 'closed') {
        const n = section.tasks.length;
        const text = `${n} ${n === 1 ? 'abgeschlossene Aufgabe' : 'abgeschlossene Aufgaben'} ${showClosed ? 'ausblenden' : 'anzeigen'}`;
        const button = compact
          ? `<button type="button" class="gantt-name-meta flex items-center gap-1.5" aria-label="${text}">${icon('circle-check', 'text-emerald-600 dark:text-emerald-400')}${n}${icon(showClosed ? 'chevron-up' : 'chevron-down')}</button>`
          : `<button type="button" class="gantt-name-meta underline">${text}</button>`;
        addRow(compact ? 12 + nameLineH : 32, '', compact ? '' : `<span class="pl-6">${button}</span>`, compact ? `<div class="gantt-name" style="display:inline-flex; margin-top:7px">${button}</div>` : '', { project: p.name, closed: '1' });
        if (!showClosed) return;
      }
      section.tasks.forEach(t => renderProjectTask(p, t, section.key));
    });
  });

  function renderProjectTask(p, t, section) {
    const span = spanPx(t.startDate, t.endDate);
    const [barColor, fillColor] = getStatusBarColors(t.status, isDark);
    const title = escapeHTML(t.title);
    const due = listDueText(t, section, today);
    const dueCls = section === 'overdue' ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-slate-500 dark:text-slate-400';
    const wide = span.width >= 110;
    const bar = t.milestone
      ? `<div class="w-4 h-4 rotate-45 rounded-[3px] border-2 shadow" style="background:${isClosed(t) ? '#10b981' : '#f59e0b'}; border-color:${isDark ? '#fde68a' : '#92400e'};"></div>`
      : `<div class="gantt-bar h-6 rounded-md border flex items-center px-2 overflow-hidden text-[11px] relative ${barColor}" style="width:${span.width}px">
          <div class="absolute left-0 top-0 bottom-0 ${fillColor}" style="width:${t.progress || 0}%"></div>
          ${compact || !wide ? '' : `<span class="relative z-10 truncate">${title}</span>`}
        </div>`;
    const beside = !compact && (t.milestone || !wide) ? `<span class="ml-1.5 text-[11px] whitespace-nowrap text-slate-700 dark:text-slate-300">${title}</span>` : '';
    addRow(projectTaskHeight(), 'projects-task hover:bg-slate-100/70 dark:hover:bg-slate-800/40',
      compact ? `${statusIcon(t.status)}<span class="text-[11px] font-mono text-slate-600 dark:text-slate-400">${t.progress || 0}%</span>` : `
        <span class="pl-6 flex-shrink-0">${statusIcon(t.status)}</span>
        <button type="button" class="flex-1 min-w-0 text-left" title="${title} – Projekt öffnen und Aufgabe zeigen">
          <span class="block truncate font-medium text-slate-800 dark:text-slate-200 ${isClosed(t) ? 'opacity-70' : ''}">${title}</span>
          <span class="block truncate text-[10px] ${dueCls}">${due}</span>
        </button>
        <span class="text-[11px] font-mono text-slate-600 dark:text-slate-400 flex-shrink-0">${t.progress || 0}%</span>`,
      `${compact ? nameLine(span.left, `<b>${title}</b>${section === 'overdue' ? `<span class="projects-chip projects-late" aria-label="${due}">${icon('clock-alert')}${getDaysOverOriginal(t, today) || ''}</span>` : ''}`) : ''}
       <div class="gantt-bar-wrapper" style="left:${span.left}px;${compact ? '' : ' top:2px;'}">${bar}${beside}</div>`,
      { project: p.name, task: t.id });
  }

  // beide Spalten gleich hoch, auch mit der waagrechten Bildlaufleiste der Zeitachse
  const scrollbar = Math.max(0, wrapper.offsetHeight - wrapper.clientHeight);
  rows.insertAdjacentHTML('beforeend', '<div style="height:24px"></div>');
  labels.insertAdjacentHTML('beforeend', `<div style="height:${24 + scrollbar}px"></div>`);

  if (projectsScrollPending && projectsData) {
    projectsScrollPending = false;
    setTimeout(() => scrollTimelineToToday('projects', false)); // nach keepScroll
  }
}

// -------------------------------------------------------------
// BEDIENEN
// -------------------------------------------------------------
function setProjectsZoom(dayWidth, anchorClientX) {
  const wrapper = document.getElementById('projectsTimelineWrapper');
  const anchorX = anchorClientX !== undefined ? anchorClientX - wrapper.getBoundingClientRect().left : wrapper.clientWidth / 2;
  const day = projectsMinDate ? projectsMinDate.getTime() + (wrapper.scrollLeft + anchorX) / projectsDayWidth * 86400000 : null;
  projectsDayWidth = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, dayWidth));
  try { localStorage.setItem(PROJECTS_ZOOM_KEY, String(projectsDayWidth)); } catch (e) {}
  render();
  if (day !== null && projectsMinDate) wrapper.scrollLeft = Math.max(0, (day - projectsMinDate.getTime()) / 86400000 * projectsDayWidth - anchorX);
}

function onProjectsClick(e) {
  const filter = e.target.closest('[data-projects-filter]');
  if (filter) {
    projectsFilter = projectsFilter === filter.dataset.projectsFilter ? null : filter.dataset.projectsFilter;
    render();
    return;
  }
  const row = e.target.closest('[data-project]');
  if (!row) return;
  const { project, task, closed } = row.dataset;
  if (task && e.target.closest('.gantt-bar-wrapper')) {
    const p = getAllProjects().find(x => x.name === project);
    const t = p && p.tasks.find(x => x.id === task);
    if (t) showTaskInfo(t, () => openProjectTask(project, task));
  } else if (task) openProjectTask(project, task);
  else if (e.target.closest('[data-open-project]')) openProject(project);
  else if (closed) toggleInSet(projectsClosedShown, project);
  else if (!projectsFilter) {
    toggleInSet(projectsExpanded, project);
    try { localStorage.setItem(PROJECTS_EXPANDED_KEY, JSON.stringify([...projectsExpanded])); } catch (err) {}
  }
}

function toggleInSet(set, value) {
  if (!set.delete(value)) set.add(value);
  render();
}

function openProjectTask(project, id) {
  if (project !== currentWorkspace.projectName) {
    try { sessionStorage.setItem(OPEN_TASK_KEY, JSON.stringify({ project, id })); } catch (e) {}
  }
  openProject(project);
  if (project === currentWorkspace.projectName) editTask(id);
}

// Nach dem Laden: die in der Übersicht angetippte Aufgabe öffnen
function openRequestedTask() {
  try {
    const wanted = JSON.parse(sessionStorage.getItem(OPEN_TASK_KEY) || 'null');
    sessionStorage.removeItem(OPEN_TASK_KEY);
    if (wanted && wanted.project === currentWorkspace.projectName) editTask(wanted.id);
  } catch (e) {}
}
