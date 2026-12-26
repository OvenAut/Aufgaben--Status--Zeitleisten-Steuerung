// Kalender: Datumsrechnung in lokaler Zeit. Alle Tage zählen gleich, auch Wochenenden und Feiertage.
// Ein Tag ist immer ein Text "JJJJ-MM-TT". Nie über toISOString() umrechnen: das liefert UTC und
// macht in Mitteleuropa aus Mitternacht den Vortag.
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

// -------------------------------------------------------------
// TAGE
// -------------------------------------------------------------
function dayKey(value) {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  if (isNaN(d)) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const toISO = (d) => dayKey(d);
const addDays = (days) => shiftDay(dayKey(new Date()), days); // relativ zu heute

function isDayKey(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || '') && !isNaN(new Date(`${value}T12:00:00`));
}

function shiftDay(key, days) {
  const d = new Date(`${key}T12:00:00`);
  d.setDate(d.getDate() + days);
  return dayKey(d);
}

function dayDiff(fromKey, toKey) {
  return Math.round((new Date(`${toKey}T12:00:00`) - new Date(`${fromKey}T12:00:00`)) / 86400000);
}

// Zeitraum auf einen neuen Start legen, die Dauer bleibt erhalten
function moveRange(start, end, newStart) {
  return { start: newStart, end: shiftDay(newStart, Math.max(0, dayDiff(start, end))) };
}

function formatDays(n) {
  return `${n} ${n === 1 ? 'Tag' : 'Tage'}`;
}
