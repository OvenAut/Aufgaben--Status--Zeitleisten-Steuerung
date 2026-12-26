// Terminlogik der Oberfläche – bewusst in deutscher Zeitzone (in UTC fallen Fehler um einen Tag nicht auf)
process.env.TZ = 'Europe/Berlin';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function board() {
  const el = { classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, dataset: {}, style: {} };
  const ctx = vm.createContext({
    console, URLSearchParams, setTimeout, clearTimeout, Intl,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { protocol: 'https:', search: '' },
    navigator: { language: 'de-DE' },
    document: { addEventListener() {}, getElementById: () => el, querySelector: () => null, querySelectorAll: () => [], body: el, documentElement: el }
  });
  vm.runInContext('var window = globalThis; window.addEventListener = () => {};', ctx);
  for (const f of ['calendar', 'core', 'storage', 'dependencies', 'plan', 'gantt-drag', 'gantt', 'print', 'overdue', 'mobile', 'projects']) {
    vm.runInContext(fs.readFileSync(new URL(`../public/js/${f}.js`, import.meta.url), 'utf8'), ctx, { filename: f });
  }
  const run = code => { const v = vm.runInContext(code, ctx); return v === undefined ? v : JSON.parse(JSON.stringify(v)); };
  return { run, set: list => run(`tasks = ${JSON.stringify(list)}.map(normalizeTask); undefined`) };
}
const T = (id, startDate, endDate, dependsOn = [], more = {}) => ({ id, title: id, status: 'Offen', startDate, endDate, dependsOn, ...more });
const dates = (b, id) => b.run(`[getTask('${id}').startDate, getTask('${id}').endDate]`);

test('Nachfolger beginnt am Tag nach dem Vorgänger, Konflikt ist weg', () => {
  const b = board();
  b.set([T('v', '2026-12-07', '2026-12-10'), T('n', '2026-12-08', '2026-12-08', ['v'])]);
  assert.equal(b.run('getConflictCount()'), 1);
  b.run("cascadeDependentTasks('v')");
  assert.deepEqual(dates(b, 'n'), ['2026-12-11', '2026-12-11']);
  assert.equal(b.run('getConflictCount()'), 0);
});

test('Alle Tage zählen gleich: Wochenende und Feiertage werden nicht übersprungen', () => {
  const b = board();
  b.set([T('v', '2026-12-21', '2026-12-24'), T('n', '2026-12-22', '2026-12-23', ['v']), T('n2', '2026-12-23', '2026-12-23', ['n'])]);
  b.run("cascadeDependentTasks('v')");
  assert.deepEqual(dates(b, 'n'), ['2026-12-25', '2026-12-26']);
  assert.deepEqual(dates(b, 'n2'), ['2026-12-27', '2026-12-27']);
});

test('Überfälliges wird auf morgen verlängert, auch vor einem Feiertag', () => {
  const b = board();
  b.run("{ const Real = Date; Date = class extends Real { constructor(...a) { super(...(a.length ? a : ['2026-12-24T10:00:00'])); } }; } saveTasks = render = showToast = () => {}; undefined");
  b.set([T('a', '2026-12-20', '2026-12-23'), T('spaeter', '2026-12-20', '2026-12-28')]);
  b.run('extendOverdueTasks()');
  assert.deepEqual(dates(b, 'a'), ['2026-12-20', '2026-12-25']);
  assert.deepEqual(dates(b, 'spaeter'), ['2026-12-20', '2026-12-28']); // bestehende Termine bleiben
});

test('Tagesrechnung über die Zeitumstellung', () => {
  const b = board();
  assert.equal(b.run("shiftDay('2026-03-28', 2)"), '2026-03-30');
  assert.equal(b.run("dayDiff('2026-10-24', '2026-10-26')"), 2);
  assert.equal(b.run("toISO(new Date(2026, 11, 10, 0, 0))"), '2026-12-10');
});

test('Puffer und kritischer Pfad', () => {
  const b = board();
  b.set([T('a', '2026-11-02', '2026-11-03'), T('b', '2026-11-04', '2026-11-06', ['a']), T('kurz', '2026-11-04', '2026-11-04', ['a']),
    T('fertig', '2026-11-02', '2026-11-20', [], { status: 'Erledigt' })]);
  assert.deepEqual(b.run('Object.fromEntries(computeSlack(tasks))'), { a: 0, b: 0, kurz: 2 });
  b.set([T('x', '2026-11-02', '2026-11-03', ['y']), T('y', '2026-11-02', '2026-11-03', ['x'])]);
  assert.equal(b.run('computeSlack(tasks).size'), 2); // Kreis führt nicht zur Endlosschleife
});

test('Soll-Ist-Abweichung in Tagen', () => {
  const b = board();
  b.set([T('a', '2026-11-02', '2026-11-10', [], { plannedStart: '2026-11-02', plannedEnd: '2026-11-06' })]);
  assert.equal(b.run("getPlanDeviation(getTask('a'))"), 4);
});

test('Ziehen: Ränder können nicht übereinander geschoben werden', () => {
  const b = board();
  const t = JSON.stringify(T('a', '2026-11-02', '2026-11-04'));
  assert.deepEqual(b.run(`draggedRange(${t}, 'move', 3)`), { start: '2026-11-05', end: '2026-11-07' });
  assert.deepEqual(b.run(`draggedRange(${t}, 'start', 9)`), { start: '2026-11-04', end: '2026-11-04' });
  assert.deepEqual(b.run(`draggedRange(${t}, 'end', -9)`), { start: '2026-11-02', end: '2026-11-02' });
});

test('Zusammenführen zweier Stände', () => {
  const b = board();
  const merge = (base, mine, theirs) => b.run(`mergeTasks(${JSON.stringify(base)}, ${JSON.stringify(mine)}, ${JSON.stringify(theirs)})`);
  const A = { id: 'a', title: 'A', notes: '', progress: 0 }, B = { id: 'b', title: 'B' };
  // verschiedene Felder, neue Aufgaben auf beiden Seiten
  let r = merge([A, B], [{ ...A, progress: 50 }, B, { id: 'm', title: 'M' }], [{ ...A, notes: 'x' }, B, { id: 't', title: 'T' }]);
  assert.deepEqual(r.tasks.map(t => t.id), ['a', 'b', 'm', 't']);
  assert.deepEqual([r.tasks[0].progress, r.tasks[0].notes, r.conflicts.length], [50, 'x', 0]);
  // dasselbe Feld: eigener Stand gilt und wird gemeldet
  r = merge([A], [{ ...A, title: 'ich' }], [{ ...A, title: 'andere' }]);
  assert.deepEqual([r.tasks[0].title, r.conflicts.length], ['ich', 1]);
  // Anhänge: beide hängen etwas an, einer entfernt das alte
  const F = (...files) => ({ ...A, attachments: files.map(file => ({ file, name: file })) });
  r = merge([F('alt')], [F('alt', 'm')], [F('t')]);
  assert.deepEqual([r.tasks[0].attachments.map(a => a.file), r.conflicts.length], [['t', 'm'], 0]);
  assert.equal('attachments' in merge([F('alt')], [A], [F('alt')]).tasks[0], false);
  // gelöscht gegen unverändert bzw. geändert
  assert.deepEqual(merge([A, B], [A], [A, B]).tasks.map(t => t.id), ['a']);
  assert.deepEqual(merge([A, B], [A], [A, { ...B, title: 'B2' }]).tasks.map(t => t.id), ['a', 'b']);
});

test('PDF: alle Aufgaben auf Seiten verteilt, Sonderzeichen maskiert', () => {
  const b = board();
  b.set(Array.from({ length: 80 }, (_, i) => T(`t${i}`, '2026-11-02', '2026-11-20', [], { title: i ? `Aufgabe ${i}` : '<Test> & Co', group: 'G' })));
  const pages = b.run('buildPrintPages(tasks)');
  assert.equal(pages.length, 3);
  assert.match(pages[0], /&lt;Test&gt; &amp; Co/);
  assert.match(pages[2], /Aufgabe 79/);
});

test('Handy-Liste: überfällig nach ursprünglichem Ende, sonst heute, später, abgeschlossen', () => {
  const b = board();
  b.set([
    T('spaeter', '2026-12-28', '2026-12-30'),
    T('heute', '2026-12-20', '2026-12-28'),
    T('heuteFaellig', '2026-12-20', '2026-12-28', [], { originalEndDate: '2026-12-24' }),
    T('verlaengert', '2026-12-01', '2026-12-28', [], { originalEndDate: '2026-12-10' }),
    T('termin', '2026-12-22', '2026-12-22', [], { milestone: true }),
    T('fertig', '2026-12-01', '2026-12-10', [], { status: 'Erledigt' }),
    T('weg', '2026-12-01', '2026-12-11', [], { status: 'Abgebrochen' })
  ]);
  assert.deepEqual(b.run("buildListSections(tasks, '2026-12-24').map(s => [s.key, s.tasks.map(t => t.id)])"), [
    ['overdue', ['verlaengert', 'termin']],
    ['today', ['heuteFaellig', 'heute']],
    ['upcoming', ['spaeter']],
    ['closed', ['weg', 'fertig']]
  ]);
  assert.equal(b.run("listDueText(getTask('verlaengert'), 'overdue', '2026-12-24')"), 'seit 14 Tagen überfällig');
  assert.equal(b.run("listDueText(getTask('heuteFaellig'), 'today', '2026-12-24')"), 'heute fällig');
});

test('Fortschritt antippen führt den Status mit', () => {
  const b = board();
  const after = (status, progress, value) => b.run(`(() => { const t = { status: '${status}', progress: ${progress} }; applyTaskProgress(t, ${value}); return [t.status, t.progress]; })()`);
  assert.deepEqual(after('Offen', 0, 25), ['In Arbeit', 25]);
  assert.deepEqual(after('In Arbeit', 50, 100), ['Erledigt', 100]);
  assert.deepEqual(after('Erledigt', 100, 75), ['In Arbeit', 75]);
  assert.deepEqual(after('Blockiert', 20, 50), ['Blockiert', 50]);
  assert.deepEqual(after('Im Testen', 90, 0), ['Im Testen', 0]);
});

test('Erledigt trägt heute als Ende ein, auch am Wochenende und an Feiertagen', () => {
  for (const [day, planned] of [['2026-12-25', '2026-12-28'], ['2026-12-26', '2026-12-28'], ['2026-12-27', '2026-12-28'], ['2026-12-22', '2026-12-30']]) {
    const b = board();
    b.run(`{ const Real = Date; Date = class extends Real { constructor(...a) { super(...(a.length ? a : ['${day}T10:00:00'])); } }; } undefined`);
    b.set([T('a', '2026-12-21', planned, [], { originalEndDate: '2026-12-23', extendedCount: 2 }), T('n', '2026-12-29', '2026-12-30', ['a'])]);
    b.run("setTaskStatus(getTask('a'), 'Erledigt')");
    assert.deepEqual(dates(b, 'a'), ['2026-12-21', day]);
    assert.equal(b.run("getTask('a').originalEndDate"), '2026-12-23');
    b.run("cascadeDependentTasks('a')");
    assert.deepEqual(dates(b, 'n'), ['2026-12-29', '2026-12-30']);
    // wieder geöffnet: alte Termine zurück
    b.run("setTaskStatus(getTask('a'), 'In Arbeit')");
    assert.deepEqual(dates(b, 'a'), ['2026-12-21', planned]);
    assert.equal(b.run("'openEnd' in getTask('a')"), false);
  }
});

test('Erledigt: früher als geplant begonnen, Meilenstein bleibt fest, Vorgänger verschiebt nichts Fertiges', () => {
  const b = board();
  const today = b.run('dayKey(new Date())');
  b.set([T('frueh', b.run('addDays(5)'), b.run('addDays(8)')), T('termin', '2026-01-05', '2026-01-05', [], { milestone: true }),
    T('v', b.run('addDays(-3)'), b.run('addDays(6)')), T('n', b.run('addDays(-1)'), b.run('addDays(4)'), ['v'])]);
  for (const id of ['frueh', 'termin', 'n']) b.run(`setTaskStatus(getTask('${id}'), 'Erledigt')`);
  assert.deepEqual(dates(b, 'frueh'), [today, today]);
  assert.deepEqual(dates(b, 'termin'), ['2026-01-05', '2026-01-05']);
  b.run("cascadeDependentTasks('v')");
  assert.deepEqual(dates(b, 'n'), [b.run('addDays(-1)'), today]);
  assert.equal(b.run('getConflictCount()'), 0);
});

test('Fertige Aufgaben (100 % oder erledigt) bleiben stehen', () => {
  const b = board();
  b.set([T('v', '2026-12-07', '2026-12-10'),
    T('voll', '2026-12-08', '2026-12-09', ['v'], { status: 'Im Testen', progress: 100 }),
    T('fertig', '2026-12-08', '2026-12-09', ['v'], { status: 'Erledigt', progress: 100 }),
    T('offen', '2026-12-08', '2026-12-09', ['v'], { status: 'In Arbeit', progress: 95 })]);
  assert.equal(b.run('getConflictCount()'), 1);
  b.run("cascadeDependentTasks('v')");
  for (const id of ['voll', 'fertig']) assert.deepEqual(dates(b, id), ['2026-12-08', '2026-12-09']);
  assert.deepEqual(dates(b, 'offen'), ['2026-12-11', '2026-12-12']);
  b.run('saveTasks = render = showToast = () => {}; undefined');
  b.set([T('voll', '2020-01-01', '2020-01-02', [], { status: 'Im Testen', progress: 100 })]);
  b.run('extendOverdueTasks()');
  assert.deepEqual(dates(b, 'voll'), ['2020-01-01', '2020-01-02']);
});

test('Leeres Enddatum aus 1.7.0 bis 1.7.2 bekommt wieder ein Datum, nie vor dem Start', () => {
  const b = board();
  b.set([T('alt', '2020-01-01', ''), T('spaeter', '2099-01-01', '')]);
  assert.deepEqual(dates(b, 'alt'), ['2020-01-01', b.run('addDays(5)')]);
  assert.deepEqual(dates(b, 'spaeter'), ['2099-01-01', '2099-01-06']);
});

test('Gantt: Gruppen nach Fortschritt, fertige unten, zugeklappt und von Hand zu öffnen', () => {
  const b = board();
  b.run("document.getElementById('filterSearch').value = ''; undefined");
  const inGroup = (id, group, progress) => T(id, '2026-12-07', '2026-12-10', [], { group, progress });
  b.set([inGroup('a', 'Fertig', 100), inGroup('b', 'Halb', 50), inGroup('c', 'Neu', 0), inGroup('d', 'Fast', 100), inGroup('e', 'Fast', 99)]);
  assert.deepEqual(b.run('buildGanttGroups(tasks).map(g => g.key)'), ['Neu', 'Halb', 'Fast', 'Fertig']);
  assert.deepEqual(b.run('buildGroups(tasks).map(g => g.key)'), ['Fertig', 'Halb', 'Neu', 'Fast']);
  assert.deepEqual(b.run("['Fertig', 'Fast'].map(isDoneGroup)"), [true, false]);
  b.run("document.getElementById = (el => id => id === 'filterGroup' ? { value: 'ALL' } : el)(document.getElementById('x')); undefined");
  assert.deepEqual(b.run("['Fertig', 'Fast'].map(isGroupCollapsed)"), [true, false]);
  b.run("setGroupCollapsed('Fertig', false)");
  assert.equal(b.run("isGroupCollapsed('Fertig')"), false);
  b.run("setGroupCollapsed('Fertig', true); currentView = 'table'; undefined");
  assert.equal(b.run("isGroupCollapsed('Fertig')"), false);
});

test('Übersicht aller Projekte: Reihenfolge, Zeitraum und Hinweise', () => {
  const b = board();
  const projects = [
    { name: 'Fertig', tasks: [T('a', '2026-12-01', '2026-12-05', [], { status: 'Erledigt', progress: 100 }), T('b', '2026-12-01', '2027-03-01', [], { status: 'Abgebrochen' })] },
    { name: 'Leer', tasks: [] },
    { name: 'Halb', tasks: [T('c', '2026-12-10', '2026-12-19', [], { progress: 50 }), T('d', '2026-12-20', '2026-12-29', [], { status: 'Blockiert', progress: 50 })] },
    { name: 'Neu', tasks: [T('e', '2026-12-20', '2026-12-27', [], { originalEndDate: '2026-12-26' })] }
  ];
  const rows = b.run(`buildProjectRows(${JSON.stringify(projects)}, null, '2026-12-26')`);
  assert.deepEqual(rows.map(r => [r.name, r.progress, r.start, r.end]), [
    ['Neu', 0, '2026-12-20', '2026-12-27'], ['Halb', 50, '2026-12-10', '2026-12-29'], ['Fertig', 100, '2026-12-01', '2026-12-05'], ['Leer', 0, null, null]]);
  assert.deepEqual(rows[0].flags, { overdue: 0, today: 1, blocked: 0 });
  assert.deepEqual(rows[1].flags, { overdue: 1, today: 0, blocked: 1 });
  assert.deepEqual(b.run(`buildProjectRows(${JSON.stringify(projects)}, 'blocked', '2026-12-26').map(r => r.name)`), ['Halb']);
});
