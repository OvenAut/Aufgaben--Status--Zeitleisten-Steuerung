// Gantt: Balken mit der Maus verschieben, Start und Ende an den Rändern ziehen.
// Mit dem Finger: Balken gedrückt halten, dann ziehen (kurzes Wischen scrollt wie gewohnt); zwei Finger zoomen.
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

const DRAG_THRESHOLD_PX = 4;  // darunter gilt es als Klick (Aufgabe öffnen)
const DRAG_EDGE_PX = 8;
const TOUCH_EDGE_PX = 18;
const TOUCH_HOLD_MS = 350;
const TOUCH_SLOP_PX = 10;
let ganttDrag = null;

function isGanttDragging() {
  return !!ganttDrag;
}

// Neuer Zeitraum nach einer Verschiebung um "days" Tage
function draggedRange(task, mode, days) {
  let start = task.startDate;
  let end = task.endDate;
  if (mode !== 'end') start = shiftDay(start, days);
  if (mode !== 'start') end = shiftDay(end, days);
  if (mode === 'start' && start > end) start = end;
  if (mode === 'end' && end < start) end = start;
  return { start, end };
}

function dragModeAt(bar, clientX, task, touch) {
  if (task.milestone) return 'move';
  const rect = bar.getBoundingClientRect();
  const edge = Math.min(touch ? TOUCH_EDGE_PX : DRAG_EDGE_PX, rect.width / 4);
  if (clientX - rect.left <= edge) return 'start';
  if (rect.right - clientX <= edge) return 'end';
  return 'move';
}

function initGanttDrag() {
  const body = document.getElementById('ganttBodyRows');
  const barAt = e => {
    const bar = e.target.closest('.gantt-bar');
    const row = bar && bar.closest('[data-task-id]');
    const task = row && getTask(row.dataset.taskId);
    return task && isDayKey(task.startDate) && isDayKey(task.endDate) ? { bar, task } : null;
  };

  body.addEventListener('pointermove', e => {
    if (ganttDrag || linkingPredecessorId) return;
    const hit = barAt(e);
    if (hit) hit.bar.style.cursor = hasFixedDates(hit.task) ? 'pointer' : dragModeAt(hit.bar, e.clientX, hit.task) === 'move' ? 'grab' : 'ew-resize';
  });

  body.addEventListener('pointerdown', e => {
    if (e.button !== 0 || linkingPredecessorId || ganttDrag) return;
    const hit = barAt(e);
    if (!hit) return;
    const wrapper = hit.bar.closest('.gantt-bar-wrapper');
    const touch = e.pointerType === 'touch';
    const drag = ganttDrag = {
      armed: !touch, startY: e.clientY, locked: hasFixedDates(hit.task),
      id: hit.task.id, mode: dragModeAt(hit.bar, e.clientX, hit.task, touch), pointerId: e.pointerId,
      startX: e.clientX, startScroll: document.getElementById('ganttTimelineWrapper').scrollLeft,
      bar: hit.bar, wrapper, left: parseFloat(wrapper.style.left), width: hit.bar.offsetWidth,
      dayWidth: ganttDayWidth, days: 0, moved: false, label: null
    };
    if (touch) setTimeout(() => {
      if (ganttDrag !== drag) return;
      if (drag.locked) { ganttDrag = null; showLockedHint(); return; }
      drag.armed = true;
      startDragVisuals(drag);
    }, TOUCH_HOLD_MS);
  });
  // nach dem Gedrückthalten soll der Finger ziehen statt scrollen
  body.addEventListener('touchmove', e => { if (ganttDrag && ganttDrag.armed) e.preventDefault(); }, { passive: false });
  body.addEventListener('contextmenu', e => { if (ganttDrag) e.preventDefault(); });

  window.addEventListener('pointermove', onGanttDragMove);
  window.addEventListener('pointerup', e => finishGanttDrag(e, true));
  window.addEventListener('pointercancel', e => finishGanttDrag(e, false));
  window.addEventListener('blur', () => finishGanttDrag(null, false));
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && ganttDrag) finishGanttDrag(null, false);
  });
}

function showLockedHint() {
  showToast('Fertige Aufgaben lassen sich nicht verschieben. Termine änderst du bei Bedarf im Editor.', 'error');
}

function startDragVisuals(d) {
  if (d.label) return;
  document.body.classList.add('is-dragging-gantt');
  d.wrapper.classList.add('dragging');
  d.label = document.createElement('div');
  d.label.className = 'gantt-drag-label';
  document.body.appendChild(d.label);
}

function onGanttDragMove(e) {
  const d = ganttDrag;
  if (!d || e.pointerId !== d.pointerId) return;
  const task = getTask(d.id);
  if (!task || !d.bar.isConnected) { finishGanttDrag(null, false); return; }
  const scroller = document.getElementById('ganttTimelineWrapper');
  const dx = e.clientX - d.startX + scroller.scrollLeft - d.startScroll;
  if (!d.armed) {
    if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > TOUCH_SLOP_PX) ganttDrag = null; // Wischen
    return;
  }
  if (!d.moved) {
    if (Math.abs(dx) < DRAG_THRESHOLD_PX) return;
    d.moved = true;
    if (d.locked) showLockedHint(); else startDragVisuals(d);
  }
  if (d.locked) return;
  e.preventDefault();

  // am Rand der Zeitleiste mitscrollen
  const view = scroller.getBoundingClientRect();
  if (e.clientX > view.right - 30) scroller.scrollLeft += 12;
  else if (e.clientX < view.left + 30) scroller.scrollLeft -= 12;

  const range = draggedRange(task, d.mode, Math.round(dx / d.dayWidth));
  d.days = Math.round(dx / d.dayWidth);
  const startShift = dayDiff(task.startDate, range.start) * d.dayWidth;
  const endShift = dayDiff(task.endDate, range.end) * d.dayWidth;
  d.wrapper.style.left = `${d.left + startShift}px`;
  if (!task.milestone) d.bar.style.width = `${Math.max(d.dayWidth * 0.8, d.width + endShift - startShift)}px`;

  d.label.innerText = task.milestone ? formatDate(range.end)
    : `${formatDate(range.start)} – ${formatDate(range.end)} · ${formatDays(dayDiff(range.start, range.end) + 1)}`;
  d.label.style.left = `${Math.min(window.innerWidth - 230, e.clientX + 14)}px`;
  d.label.style.top = `${Math.max(4, e.clientY - 38)}px`;
}

function finishGanttDrag(e, commit) {
  const d = ganttDrag;
  if (!d || (e && e.pointerId !== d.pointerId)) return;
  ganttDrag = null;
  if (d.label) {
    document.body.classList.remove('is-dragging-gantt');
    d.wrapper.classList.remove('dragging');
    d.label.remove();
  }
  if (!d.moved) return; // einfacher Klick
  // der Klick direkt nach dem Loslassen soll die Aufgabe nicht öffnen
  const swallow = ev => { ev.stopPropagation(); ev.preventDefault(); };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);

  const task = getTask(d.id);
  const range = task && commit && !d.locked ? draggedRange(task, d.mode, d.days) : null;
  if (range && (range.start !== task.startDate || range.end !== task.endDate)) applyDraggedRange(task, range);
  else render();
}

function applyDraggedRange(task, range) {
  const before = new Map(tasks.map(t => [t.id, `${t.startDate}|${t.endDate}`]));
  if (range.end !== task.endDate) {
    // von Hand neu geplant -> Markierung "automatisch verlängert" entfällt
    delete task.originalEndDate;
    delete task.extendedCount;
  }
  task.startDate = range.start;
  task.endDate = range.end;
  const held = shiftAfterPredecessors(task);
  cascadeDependentTasks(task.id);
  const followers = tasks.filter(t => t !== task && before.get(t.id) !== `${t.startDate}|${t.endDate}`).length;
  saveTasks();
  render();
  const extra = [held ? 'beginnt frühestens nach den Vorgängern' : '', followers ? `${followers} Nachfolger mitverschoben` : ''].filter(Boolean).join(', ');
  showToast(`„${task.title}“: ${formatDate(task.startDate)} – ${formatDate(task.endDate)}${extra ? ` (${extra})` : ''}`, 'success', undoOption());
}
