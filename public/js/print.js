// Gantt als PDF: eigene, seitenweise aufgeteilte Zeichnung (A4 quer) statt des Bildschirmausschnitts.
// Berücksichtigt Filter, Gruppierung, Soll-Ist und kritischen Pfad.
// Teil des Projekt-Status-Boards – klassisches Script (kein ES-Modul).

const PRINT = { width: 1100, height: 740, head: 84, foot: 26, label: 330, row: 20 };
PRINT.rowsPerPage = Math.floor((PRINT.height - PRINT.head - PRINT.foot) / PRINT.row);

function printText(x, y, text, { size = 9, color = '#0f172a', weight = 400, anchor = 'start', max = 0 } = {}) {
  let value = String(text ?? '');
  // grobe Zeichenbreite reicht zum Kürzen
  const limit = max ? Math.floor(max / (size * 0.54)) : 0;
  if (limit && value.length > limit) value = `${value.slice(0, Math.max(1, limit - 1))}…`;
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${anchor}">${escapeHTML(value)}</text>`;
}

// Liefert die Seiten als Liste von SVG-Texten
function buildPrintPages(list) {
  const valid = list.filter(t => isDayKey(t.startDate) && isDayKey(t.endDate));
  if (!valid.length) return [];
  const slack = showCritical ? computeSlack(tasks) : new Map();
  const today = dayKey(new Date());

  const keys = valid.flatMap(t => [t.startDate, t.endDate, ...(showBaseline && hasBaseline(t) ? [t.plannedStart, t.plannedEnd] : [])]);
  const from = shiftDay(keys.reduce((a, b) => (a < b ? a : b)), -1);
  const to = shiftDay(keys.reduce((a, b) => (a > b ? a : b)), 2);
  const days = dayDiff(from, to) + 1;
  const dayW = (PRINT.width - PRINT.label) / days;
  const xOf = key => PRINT.label + dayDiff(from, key) * dayW;

  const rows = [];
  buildGanttGroups(valid).forEach(group => {
    if (group.key !== null) rows.push({ group });
    group.tasks.forEach(task => rows.push({ task }));
  });
  const pageCount = Math.ceil(rows.length / PRINT.rowsPerPage);

  const grid = height => {
    let out = '';
    let lastMonthX = -100;
    for (let i = 0; i < days; i++) {
      const key = shiftDay(from, i);
      const x = PRINT.label + i * dayW;
      const date = new Date(`${key}T12:00:00`);
      if (dayW >= 3 && [0, 6].includes(date.getDay())) out += `<rect x="${x}" y="${PRINT.head}" width="${dayW}" height="${height}" fill="#f1f5f9"/>`;
      if (date.getDate() === 1 || i === 0) {
        out += `<line x1="${x}" y1="52" x2="${x}" y2="${PRINT.head + height}" stroke="#94a3b8" stroke-width="0.6"/>`;
        const monthLeft = (new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate() - date.getDate() + 1) * dayW;
        if (x - lastMonthX > 46 && (date.getDate() === 1 || monthLeft > 46)) {
          out += printText(x + 3, 63, date.toLocaleDateString('de-DE', { month: 'short', year: '2-digit' }), { size: 8.5, weight: 600 });
          lastMonthX = x;
        }
      }
      if (date.getDay() === 1 && dayW * 7 >= 24) {
        out += `<line x1="${x}" y1="68" x2="${x}" y2="${PRINT.head + height}" stroke="#e2e8f0" stroke-width="0.6"/>`;
        out += printText(x + 2, 79, dayW * 7 >= 60 ? `KW ${getWeekNumber(date)} · ${date.getDate()}.${date.getMonth() + 1}.` : `KW ${getWeekNumber(date)}`, { size: 7, color: '#64748b' });
      }
    }
    return out;
  };

  const drawTask = (t, y) => {
    const mid = y + PRINT.row / 2;
    const color = STATUS_COLORS[t.status] || '#64748b';
    const critical = slack.has(t.id) && slack.get(t.id) <= 0;
    const deviation = showBaseline ? getPlanDeviation(t) : null;
    let out = printText(14, y + 13.5, t.title, { max: 180 }) +
      printText(262, y + 13.5, `${formatDate(t.startDate).slice(0, 6)} – ${formatDate(t.endDate).slice(0, 6)}`, { size: 7.5, color: '#475569', anchor: 'end' }) +
      printText(290, y + 13.5, `${t.progress || 0}%`, { size: 7.5, color: '#475569', anchor: 'end' });
    if (deviation) out += printText(PRINT.label - 6, y + 13.5, formatDeviation(deviation), { size: 7.5, weight: 600, color: deviation > 0 ? '#be123c' : '#047857', anchor: 'end' });
    if (showBaseline && hasBaseline(t)) {
      out += `<rect x="${xOf(t.plannedStart)}" y="${y + PRINT.row - 4}" width="${Math.max(1.5, (dayDiff(t.plannedStart, t.plannedEnd) + 1) * dayW)}" height="2.5" fill="#94a3b8"/>`;
    }
    if (t.milestone) {
      const x = xOf(t.endDate) + dayW / 2;
      return out + `<path d="M${x} ${mid - 6} l6 6 l-6 6 l-6 -6 z" fill="${isClosed(t) ? '#10b981' : '#f59e0b'}" stroke="${critical ? '#ea580c' : '#92400e'}"/>`;
    }
    const x = xOf(t.startDate);
    const w = Math.max(2, (dayDiff(t.startDate, t.endDate) + 1) * dayW);
    return out + `<rect x="${x}" y="${y + 4}" width="${w}" height="10" rx="2" fill="${color}" fill-opacity="0.35" stroke="${critical ? '#ea580c' : color}" stroke-width="${critical ? 1.6 : 0.7}"/>` +
      `<rect x="${x}" y="${y + 4}" width="${w * Math.min(100, t.progress || 0) / 100}" height="10" rx="2" fill="${color}"/>`;
  };

  const drawGroup = (group, y) => {
    const start = group.tasks.reduce((a, t) => (t.startDate < a ? t.startDate : a), group.tasks[0].startDate);
    const end = group.tasks.reduce((a, t) => (t.endDate > a ? t.endDate : a), group.tasks[0].endDate);
    const color = ganttGroupColor(group.key);
    return `<rect x="0" y="${y}" width="${PRINT.label}" height="${PRINT.row}" fill="#f1f5f9"/><rect x="0" y="${y}" width="4" height="${PRINT.row}" fill="${color}"/>` +
      printText(9, y + 13.5, `${group.key} (${group.tasks.filter(t => t.status === 'Erledigt').length}/${group.tasks.length})`, { weight: 700, max: 300 }) +
      `<rect x="${xOf(start)}" y="${y + 7}" width="${(dayDiff(start, end) + 1) * dayW}" height="5" fill="${color}"/>`;
  };

  const legend = (() => {
    let x = 0;
    const items = STATUS_ORDER.map(s => [STATUS_COLORS[s], s]);
    if (showBaseline) items.push(['#94a3b8', 'Soll-Termin (Linie unten)']);
    if (showCritical) items.push(['#ea580c', 'kritisch (Rahmen)']);
    return items.map(([color, label]) => {
      const part = `<rect x="${x}" y="${PRINT.height - 14}" width="8" height="8" rx="1.5" fill="${color}"/>${printText(x + 12, PRINT.height - 7, label, { size: 8, color: '#475569' })}`;
      x += 26 + label.length * 4.6;
      return part;
    }).join('');
  })();

  return Array.from({ length: pageCount }, (_, p) => {
    const pageRows = rows.slice(p * PRINT.rowsPerPage, (p + 1) * PRINT.rowsPerPage);
    const height = pageRows.length * PRINT.row;
    const yOf = new Map();
    let body = '';
    pageRows.forEach((row, i) => {
      const y = PRINT.head + i * PRINT.row;
      if (row.task) yOf.set(row.task.id, y + 9);
      body += row.group ? drawGroup(row.group, y) : drawTask(row.task, y);
      body += `<line x1="0" y1="${y + PRINT.row}" x2="${PRINT.width}" y2="${y + PRINT.row}" stroke="#e2e8f0" stroke-width="0.5"/>`;
    });
    // Abhängigkeiten, soweit beide Aufgaben auf dieser Seite stehen
    pageRows.filter(r => r.task).forEach(({ task }) => getPredecessors(task).forEach(pred => {
      if (!yOf.has(pred.id)) return;
      const x1 = xOf(shiftDay(pred.endDate, 1)), x2 = task.milestone ? xOf(task.endDate) + dayW / 2 - 6 : xOf(task.startDate);
      const y1 = yOf.get(pred.id), y2 = yOf.get(task.id);
      const color = { done: '#10b981', wait: '#6366f1', conflict: '#ef4444' }[getDependencyState(pred, task)];
      const midY = y2 > y1 ? y2 - 10 : y2 + 10;
      const path = x2 - x1 >= 6 ? `M${x1} ${y1} H${x2 - 4} V${y2} H${x2 - 1}` : `M${x1} ${y1} h3 V${midY} H${x2 - 5} V${y2} H${x2 - 1}`;
      body += `<path d="${path}" fill="none" stroke="${color}" stroke-width="0.9"/><path d="M${x2} ${y2} l-4 -2.2 v4.4 z" fill="${color}"/>`;
    }));
    if (today >= from && today <= to) {
      const x = xOf(today) + dayW / 2;
      body += `<line x1="${x}" y1="${PRINT.head - 4}" x2="${x}" y2="${PRINT.head + height}" stroke="#ef4444" stroke-width="1" stroke-dasharray="3,2"/>`;
    }
    const filtered = valid.length < tasks.length ? ` · ${valid.length} von ${tasks.length} Aufgaben` : ` · ${valid.length} Aufgaben`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PRINT.width} ${PRINT.height}" font-family="Inter, 'Segoe UI', sans-serif">
      <rect width="${PRINT.width}" height="${PRINT.height}" fill="#ffffff"/>
      ${printText(0, 18, currentWorkspace.projectName, { size: 16, weight: 700, max: 700 })}
      ${printText(0, 36, `Terminplan${filtered}${getPlanSummary() ? ` · ${getPlanSummary()}` : ''}`, { size: 9.5, color: '#475569' })}
      ${printText(PRINT.width, 18, `Stand ${new Date().toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}`, { size: 9, color: '#475569', anchor: 'end' })}
      ${printText(PRINT.width, 32, `Seite ${p + 1} von ${pageCount}`, { size: 9, color: '#475569', anchor: 'end' })}
      ${grid(height)}${body}${legend}
    </svg>`;
  });
}

let pdfRunning = false;

function exportGanttPdf() {
  document.getElementById('dropdownMenu').classList.add('hidden');
  if (pdfRunning) return;
  const pages = buildPrintPages(getFilteredTasks());
  if (!pages.length) {
    showToast('Keine Aufgaben zum Drucken sichtbar', 'error');
    return;
  }
  document.getElementById('printRoot').innerHTML = pages.map(p => `<div class="print-page">${p}</div>`).join('');
  document.body.classList.add('printing');
  if (window.chrome && window.chrome.webview) {
    // Desktop-App: Speichern-Dialog und PDF übernimmt das Programm (MainWindow.xaml.cs)
    pdfRunning = true;
    window.chrome.webview.postMessage({ type: 'pdf', name: `${currentWorkspace.projectName}_Terminplan_${dayKey(new Date())}.pdf` });
  } else {
    window.print();
    endPrint();
  }
}

function endPrint() {
  pdfRunning = false;
  document.body.classList.remove('printing');
  document.getElementById('printRoot').innerHTML = '';
}

function initPrint() {
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      if (!isAnyModalOpen()) exportGanttPdf();
    }
  });
  if (window.chrome && window.chrome.webview) {
    window.chrome.webview.addEventListener('message', e => {
      if (!e.data || e.data.type !== 'pdf') return;
      endPrint();
      if (e.data.ok) showToast(`PDF gespeichert: ${e.data.file}`, 'success', { duration: 5000 });
      else if (e.data.error) showToast(`PDF nicht gespeichert: ${e.data.error}`, 'error', { duration: 6000 });
    });
  }
}
