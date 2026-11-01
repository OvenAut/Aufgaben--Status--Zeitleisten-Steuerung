# Projekt Status & Aufgaben Board

Aufgaben-, Status- und Zeitleisten-Steuerung für Automatisierungsprojekte – Gantt-Chart, Kanban und Tabelle.
Läuft als **Windows-Programm** (lokaler Server + Browser) und protokolliert jede Änderung mit Zeitstempel.

## Desktop-App (Windows, .NET 10)

`Projekt-Status-Board.exe` aus `desktop/` ist eine eigenständige Windows-Anwendung (WPF + WebView2):
eigenes Fenster und Programmsymbol, kein Konsolenfenster, kein Browser-Tab, kein Webserver und kein Port.

**Voraussetzungen:** Windows 10/11, [.NET 10 Desktop Runtime](https://dotnet.microsoft.com/download/dotnet/10.0)
(„.NET Desktop Runtime 10.0.x“, x64) und die Microsoft Edge WebView2 Runtime (bei Windows 10/11 vorinstalliert).

- Daten wie bei der Node-Version im Ordner `daten` neben der EXE (sonst `%APPDATA%\Projekt-Status-Board\daten`) –
  gleiches Format, vorhandene Daten laufen ohne Umzug weiter
- Exporte und Berichte mit Windows-Speichern-Dialog, Fenstergröße wird gemerkt,
  dunkle Titelleiste im Dunkelmodus, nur eine Instanz je Datenordner
- Symbol im Infobereich (neben der Uhr): Klick öffnet das Fenster, Rechtsklick → Öffnen /
  Mit Windows starten / Beenden. Schließen (X) blendet das Fenster nur aus, das Programm läuft weiter;
  wirklich beendet wird es über „Beenden“
- „Mit Windows starten“ trägt das Programm für den angemeldeten Benutzer in den Autostart ein
  (Registry `HKCU\…\Run`, keine Administratorrechte) und startet es dann unsichtbar im Infobereich
- Hell/Dunkel richtet sich beim ersten Start nach Windows, danach nach der eigenen Wahl
- Startoptionen: `--minimized` (nur im Infobereich starten), `--data <Ordner>`, `--projekt <Name>`, `--devtools`

Aufbau:

```
desktop/BoardCore/            Speicherung, Änderungsprotokoll, API (C#-Nachbau von server/server.js)
desktop/ProjektStatusBoard/   WPF-Fenster mit WebView2; public/ ist eingebettet, /api/... geht direkt an BoardCore
desktop/DevHost/              Test-Host: dieselbe API über HTTP, läuft auch unter Linux/macOS
desktop/tests/parity.mjs      Vergleichstest Node-Server ↔ C#-Nachbau
```

Bauen (.NET 10 SDK, geht auch unter Linux):

```bash
dotnet publish desktop/ProjektStatusBoard/ProjektStatusBoard.csproj -c Release -o dist/desktop
```

Der Workflow `.github/workflows/build-desktop.yml` baut die EXE auf Windows, startet sie mit `--selftest`
(Oberfläche laden, Aufgabe speichern, Dateien prüfen) und stellt sie als Download bereit.

## Benutzung (Node-Version, Windows)

1. `Projekt-Status-Board.exe` in einen eigenen Ordner legen, z. B. `Dokumente\Projekt-Board\`
   (nicht nach `C:\Programme`, dort darf nicht geschrieben werden).
2. Doppelklick – ein Konsolenfenster öffnet sich und das Board erscheint im Standardbrowser
   unter `http://127.0.0.1:3210/`.
3. Das Konsolenfenster offen lassen; schließen beendet das Programm.

Beim ersten Start fragt Windows SmartScreen nach, weil die EXE nicht signiert ist:
„Weitere Informationen“ → „Trotzdem ausführen“.

Die Daten liegen im Ordner **`daten`** neben der EXE:

```
daten/
  Hauptprojekt/
    tasks.json            aktueller Stand
    history.jsonl         Änderungsprotokoll (jede Änderung mit Uhrzeit)
    backups/tasks_JJJJ-MM-TT.json   Stand vom Tagesbeginn
  Linie 2/ …              weitere Projekte (Menü ⋮ → „Neues Projekt …“)
  _papierkorb/            gelöschte Projekte (Menü ⋮ → Papierkorb-Symbol bzw. „Dieses Projekt löschen …“)
```

Projekte lassen sich nach Rückfrage löschen, auch das Hauptprojekt. Der Ordner wird dabei nach
`daten/_papierkorb/<Projekt>_<Zeitpunkt>` verschoben; zum Wiederherstellen den Ordner zurück nach
`daten/` kopieren und auf den Projektnamen umbenennen. Demodaten gibt es nur beim allerersten Start.

Ist der Ordner neben der EXE nicht beschreibbar, wird `%APPDATA%\Projekt-Status-Board\daten` verwendet
(der tatsächliche Pfad steht im Konsolenfenster).

**Umzug von der HTML-Version:** In der alten Version Menü ⋮ → „Export als JSON“, in der App
Menü ⋮ → „Backup importieren“. Der Import wird im Protokoll als „importiert“ vermerkt.

Startoptionen: `Projekt-Status-Board.exe --port 3300 --no-browser --data D:\Projektdaten`

## Funktionen

- **Gantt-Chart** mit stufenlosem Zoom (Lupen-Knöpfe oder Strg/⌘ + Mausrad, Tage … Jahr)
- **Gruppen** (Gruppe / Phase / Status) mit einklappbaren Sammelbalken, Drag & Drop zwischen Gruppen
- **Abhängigkeiten** Ende → Anfang, mehrere Vorgänger, farbige Verbindungen (freigegeben / wartet / Konflikt)
- **Schnellerfassung** oben: nur Titel + Beschreibung, Zuordnung später („Eingang“)
- **KI-Rechtschreibprüfung**: Prompt + JSON in die Zwischenablage, Antwort der KI per „KI-Korrektur“ zurück
- **Tages- und Wochenbericht** mit Änderungsprotokoll, KI-Prompts „Bericht verbessern“ und „Auswerten“
- Kanban, Tabelle, Filter, Meilensteine, Verantwortliche, Import/Export (JSON, CSV), KI-Schnellimport

## Ohne Installation

`public/projekt_status_aufgaben_board.html` lässt sich auch direkt per Doppelklick öffnen.
Dann wird nur im Browser (`localStorage`) gespeichert – ohne Änderungsprotokoll und ohne Projekte-Ordner.

## Entwicklung

Voraussetzung: Node.js 22+

```bash
npm install
```

```bash
npm start
```

| Befehl | Zweck |
| --- | --- |
| `npm start` | Server starten und Browser öffnen (`npm run dev` ohne Browser) |
| `npm run build:css` | Tailwind-CSS nach `public/css/tailwind.css` bauen (nach neuen Klassen nötig) |
| `npm run watch:css` | Tailwind beim Bearbeiten automatisch neu bauen |
| `npm run build:exe` | `dist/Projekt-Status-Board.exe` bauen (geht auch unter Linux/macOS) |
| `npm run build:exe:linux` | Linux-Programmdatei `dist/projekt-status-board` bauen |
| `node tools/fetch-icons.mjs NAME …` | Lucide-Icons nachladen, z. B. `calendar flag` |

`build:exe` nutzt die in Node eingebaute „Single Executable Application“: Die Web-App aus `public/`
wird in eine Kopie der Node-Laufzeit eingebettet. Für ein fremdes Zielsystem wird die passende
Node-Version von nodejs.org geladen und per SHA-256 geprüft. Der GitHub-Workflow
`.github/workflows/build-exe.yml` baut und testet die EXE auf Windows und stellt sie als Download bereit.

### Aufbau

```
server/server.js          lokaler Server (nur Node-Bordmittel): Web-App, API, Speicherung, Protokoll
public/                   Web-App
  projekt_status_aufgaben_board.html
  css/ tailwind.css (gebaut) · fonts.css · board.css
  js/  core · dependencies · gantt · views · dialogs · ai-proofread · quick-add · reports · main
       icons.js (gebaut aus assets/icons/lucide)
  assets/icons/lucide/    Lucide-SVGs (ISC)
  assets/fonts/           Inter, JetBrains Mono (SIL OFL 1.1)
tools/                    Build-Skripte (EXE, Icons)
```

Die Scripts im Browser sind klassische `<script>`-Dateien (keine ES-Module), damit die HTML-Datei
auch per Doppelklick funktioniert. Sie teilen sich den globalen Scope; die Reihenfolge der
`<script>`-Tags ist wichtig.

### API des lokalen Servers

| Methode | Pfad | |
| --- | --- | --- |
| GET | `/api/health` | Version, Datenordner |
| GET | `/api/projects` | Projekte mit Anzahl Aufgaben |
| GET | `/api/projects/<Projekt>/tasks` | Aufgaben |
| PUT | `/api/projects/<Projekt>/tasks` | kompletten Stand speichern; Unterschiede werden protokolliert (`?reason=import` fasst zusammen) |
| DELETE | `/api/projects/<Projekt>` | Projekt in den Papierkorb (`daten/_papierkorb`) verschieben |
| GET | `/api/projects/<Projekt>/history?from=JJJJ-MM-TT&to=JJJJ-MM-TT` | Änderungsprotokoll |

Der Server lauscht nur auf `127.0.0.1` – andere Rechner im Netz haben keinen Zugriff.

### Icons (Lucide)

Icons von [lucide.dev](https://lucide.dev/icons/) liegen als SVG im Repository, `public/js/icons.js` bündelt sie als Sprite:

```html
<svg class="icon text-emerald-500"><use href="#i-plus"></use></svg>
```

```js
icon('plus', 'text-xs text-emerald-500')      // Markup als String
setIcon(element, 'check', 'text-emerald-300') // vorhandenes Icon austauschen
```

Neue Icons: `node tools/fetch-icons.mjs calendar flag` (lädt aus dem npm-Paket `lucide-static` und baut den Sprite neu).
Von Hand heruntergeladene SVGs in `public/assets/icons/lucide/` legen und `npm run build:icons` ausführen.
