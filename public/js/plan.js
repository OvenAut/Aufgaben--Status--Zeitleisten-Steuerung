// Soll-Ist-Vergleich (festgeschriebener Plan) und kritischer Pfad
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

const PLAN_VIEW_KEY = `${STORAGE_KEY}_planview`;
let showBaseline = false;
let showCritical = false;
let criticalSlack = new Map(); // Aufgaben-ID -> Puffer in Tagen, beim Zeichnen aktualisiert

// -------------------------------------------------------------
// SOLL-IST: plannedStart / plannedEnd je Aufgabe
// -------------------------------------------------------------
function hasBaseline(t) {
  return isDayKey(t.plannedStart) && isDayKey(t.plannedEnd);
}

// Abweichung des Endes vom Plan in Tagen (+ = später); null ohne Plan
function getPlanDeviation(t) {
  return hasBaseline(t) && isDayKey(t.endDate) ? dayDiff(t.plannedEnd, t.endDate) : null;
}

function formatDeviation(n) {
  return `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)} T`;
}

function setBaseline() {
  document.getElementById('dropdownMenu').classList.add('hidden');
  if (!tasks.length) return;
  const existing = tasks.some(hasBaseline);
  if (existing && !confirm('Es gibt schon einen festgeschriebenen Plan.\n\nMit den heutigen Terminen überschreiben? Bisherige Abweichungen beginnen dann wieder bei null.')) return;
  tasks.forEach(t => {
    t.plannedStart = t.startDate;
    t.plannedEnd = t.endDate;
  });
  saveTasks();
  showBaseline = true;
  savePlanView();
  render();
  showToast(`Plan festgeschrieben: ${tasks.length} Aufgabe(n)`, 'success', undoOption());
}

function toggleBaseline() {
  if (!showBaseline && !tasks.some(hasBaseline)) {
    if (confirm('Noch kein Plan festgeschrieben.\n\nDie heutigen Termine jetzt als Soll übernehmen? Spätere Verschiebungen werden dann als Abweichung angezeigt.')) setBaseline();
    return;
  }
  showBaseline = !showBaseline;
  savePlanView();
  render();
}

// -------------------------------------------------------------
// KRITISCHER PFAD: Puffer je offener Aufgabe bis zum Projektende
// -------------------------------------------------------------
// Rechnet in Tagen. Puffer 0 = jede Verzögerung verschiebt den Endtermin.
function computeSlack(list) {
  const open = list.filter(t => !isClosed(t) && isDayKey(t.startDate) && isDayKey(t.endDate));
  const slack = new Map();
  if (!open.length) return slack;

  const anchor = open.reduce((min, t) => (t.startDate < min ? t.startDate : min), open[0].startDate);
  const end = new Map(open.map(t => [t.id, dayDiff(anchor, t.endDate)]));
  const duration = new Map(open.map(t => [t.id, t.milestone ? 1 : Math.max(1, dayDiff(t.startDate, t.endDate) + 1)]));
  const projectEnd = Math.max(...end.values());
  const successors = new Map(open.map(t => [t.id, []]));
  open.forEach(t => (t.dependsOn || []).forEach(pid => { if (successors.has(pid)) successors.get(pid).push(t.id); }));

  const latest = new Map();
  const latestEnd = (id, path) => {
    if (latest.has(id)) return latest.get(id);
    if (path.has(id)) return projectEnd; // Kreis in importierten Daten
    path.add(id);
    let value = projectEnd;
    successors.get(id).forEach(sid => { value = Math.min(value, latestEnd(sid, path) - duration.get(sid)); });
    path.delete(id);
    latest.set(id, value);
    return value;
  };
  open.forEach(t => slack.set(t.id, latestEnd(t.id, new Set()) - end.get(t.id)));
  return slack;
}

function isCritical(id) {
  return criticalSlack.has(id) && criticalSlack.get(id) <= 0;
}

function toggleCritical() {
  showCritical = !showCritical;
  savePlanView();
  render();
}

// -------------------------------------------------------------
// ANZEIGE
// -------------------------------------------------------------
function initPlanView() {
  if (IS_MOBILE_APP) return; // dort ohne Knöpfe, siehe .desktop-only
  const stored = readStored(PLAN_VIEW_KEY) || {};
  showBaseline = !!stored.baseline;
  showCritical = !!stored.critical;
}

function savePlanView() {
  writeStored(PLAN_VIEW_KEY, { baseline: showBaseline, critical: showCritical });
}

// vor dem Zeichnen des Gantts: Werte berechnen, Knöpfe und Kurzfassung aktualisieren
function updatePlanView() {
  criticalSlack = showCritical ? computeSlack(tasks) : new Map();
  [['btnBaseline', showBaseline], ['btnCritical', showCritical]].forEach(([id, on]) => {
    const btn = document.getElementById(id);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.classList.toggle('plan-toggle-on', on);
  });
  document.getElementById('planSummary').innerText = getPlanSummary();
}

function getPlanSummary() {
  const active = tasks.filter(t => t.status !== 'Abgebrochen' && isDayKey(t.endDate));
  if (!active.length || (!showBaseline && !showCritical)) return '';
  const max = keys => keys.reduce((a, b) => (a > b ? a : b));
  const end = max(active.map(t => t.endDate));
  const parts = [`Projektende ${formatDate(end)}`];
  const planned = active.filter(hasBaseline);
  if (showBaseline && planned.length) {
    const target = max(planned.map(t => t.plannedEnd));
    parts.push(`Soll ${formatDate(target)} (${formatDeviation(dayDiff(target, end))})`);
  }
  if (showCritical) parts.push(`${[...criticalSlack.values()].filter(v => v <= 0).length} kritisch`);
  return parts.join(' · ');
}

// Zusatzangaben in der Aufgabenzeile links
function getPlanInfo(t) {
  const out = [];
  const deviation = showBaseline ? getPlanDeviation(t) : null;
  if (deviation) {
    const tone = deviation > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400';
    out.push(`<span class="flex-shrink-0 font-semibold ${tone}" title="Soll-Ende ${formatDate(t.plannedEnd)}, Abweichung in Tagen">${formatDeviation(deviation)}</span>`);
  }
  if (criticalSlack.has(t.id)) {
    const n = criticalSlack.get(t.id);
    out.push(n <= 0
      ? '<span class="flex-shrink-0 font-semibold text-orange-600 dark:text-orange-400" title="Jede Verzögerung verschiebt das Projektende">kritisch</span>'
      : `<span class="flex-shrink-0" title="So viele Tage darf sich die Aufgabe verspäten, ohne das Projektende zu verschieben">Puffer ${formatDays(n)}</span>`);
  }
  return out;
}
