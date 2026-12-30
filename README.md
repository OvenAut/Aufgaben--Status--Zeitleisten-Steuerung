# Projekt Status & Aufgaben Board

Aufgaben-, Status- und Zeitleisten-Steuerung für Automatisierungsprojekte – Gantt-Chart, Kanban und Tabelle.
Läuft als **Windows-Desktop-App** und als schlanke **Android-App** (C# 15, .NET 11), protokolliert jede Änderung mit
Zeitstempel und gleicht PC und Handy über OneDrive ab.

## Desktop-App (Windows, .NET 11)

`Projekt-Status-Board.exe` aus `desktop/` ist eine eigenständige Windows-Anwendung (WPF + WebView2):
eigenes Fenster und Programmsymbol, kein Konsolenfenster, kein Browser-Tab, kein Webserver und kein Port.

**Voraussetzungen:** Windows 10/11, [.NET 11 Desktop Runtime](https://dotnet.microsoft.com/download/dotnet/11.0)
(„.NET Desktop Runtime 11.0.x“, x64) und die Microsoft Edge WebView2 Runtime (bei Windows 10/11 vorinstalliert).

- Daten im Ordner `daten` neben der EXE (sonst `%APPDATA%\Projekt-Status-Board\daten`);
  Daten der früheren Node-Version laufen ohne Umzug weiter
- Exporte und Berichte mit Windows-Speichern-Dialog, Fenstergröße wird gemerkt,
  dunkle Titelleiste im Dunkelmodus, nur eine Instanz je Datenordner
- Symbol im Infobereich (neben der Uhr): Klick öffnet das Fenster, Rechtsklick → Öffnen /
  Datenordner wählen / Mit Windows starten / Beenden. Schließen (X) blendet das Fenster nur aus, das Programm läuft weiter;
  wirklich beendet wird es über „Beenden“
- „Mit Windows starten“ trägt das Programm für den angemeldeten Benutzer in den Autostart ein
  (Registry `HKCU\…\Run`, keine Administratorrechte) und startet es dann unsichtbar im Infobereich
- Hell/Dunkel richtet sich beim ersten Start nach Windows, danach nach der eigenen Wahl
- **Updates:** Liegt eine neue Version bereit, meldet sie das Board unter der Kopfzeile (und neben der Uhr). „Installieren“ ersetzt die EXE
  an ihrem Platz und startet neu; Verknüpfungen und Autostart gelten weiter. Von Hand: Menü ⋮ → „Nach Updates suchen“
- Startoptionen: `--minimized` (nur im Infobereich starten), `--data <Ordner>`, `--projekt <Name>`, `--devtools`

Aufbau:

```
desktop/BoardCore/            Speicherung, Änderungsprotokoll, API (C#)
desktop/ProjektStatusBoard/   WPF-Fenster mit WebView2; public/ ist eingebettet, /api/... geht direkt an BoardCore
desktop/ProjektStatusBoard.Android/   Android-App: WebView mit derselben Oberfläche, BoardCore direkt in der App
desktop/DevHost/              Entwicklung und Tests: dieselbe API und Oberfläche über HTTP
public/                       Web-Oberfläche (HTML, CSS, JavaScript)
tests/                        automatische Tests
```

Bauen (.NET 11 SDK, geht auch unter Linux):

```bash
dotnet publish desktop/ProjektStatusBoard/ProjektStatusBoard.csproj -c Release -o dist/desktop
```

Der Workflow `.github/workflows/build-desktop.yml` baut die EXE auf Windows, startet sie mit `--selftest`
(Oberfläche laden, Aufgabe speichern, PDF erzeugen, Dateien prüfen) und stellt sie als Download bereit.

## Android-App (ab Android 10)

Dieselbe Oberfläche mit Liste, Gantt, Kanban und Tabelle, Aufgaben anlegen und bearbeiten, Schnellerfassung, Filter, Rückgängig,
Sicherungen und JSON-Export/-Import. Berichte, KI-Schnellimport, PDF, CSV, Soll-Ist und kritischer Pfad gibt es nur am PC.

- **Liste** als Startansicht: überfällige, heutige und kommende Aufgaben untereinander; Prozentzahl antippen ändert den Fortschritt
  (über 0 wird aus „Offen“ „In Arbeit“, „Fertig“ setzt „Erledigt“)
- **Leiste unten:** Liste, Gantt, neue Aufgabe, Kanban, Tabelle. „Nur offene“ blendet Erledigtes und Abgebrochenes aus
- **Aufgabe bearbeiten** (auch am PC): zuerst nächster Schritt, Notizen, Fortschritt, Status und die KI-Rechtschreibprüfung; Titel, Gruppe, Termine und der Rest
  klappen unter „Weitere Angaben“ auf. Beim Anlegen sind alle Felder zu sehen
- **KI-Rechtschreibprüfung** im Formular: „Prüfen lassen“ kopiert die Texte mit Prompt, in der KI-App einfügen, ganze Antwort kopieren,
  zurück im Board „Korrektur einfügen“. Kein Schlüssel nötig. Beim Speichern wird nichts automatisch kopiert
- **Anhänge** (auch am PC): Bilder, PDFs, PowerPoints und andere Dateien bis 100 MB, im Editor unter „Anhänge“. Am PC auch per Ziehen mit der Maus,
  am Handy auch direkt mit der Kamera. Antippen öffnet die Datei in der passenden App; am PC zeigt das Board Programme, Skripte und unbekannte
  Dateiarten nur im Ordner. Eine Büroklammer zeigt in allen Ansichten, welche Aufgabe Anhänge hat. Die Dateien liegen in
  `<Projekt>/anhaenge/`. Das Handy lädt sie im Hintergrund hoch und holt fremde erst beim Antippen (Bilder bis 3 MB beim Öffnen der Aufgabe).
  Entfernte Anhänge bleiben liegen, damit Rückgängig und Sicherungen funktionieren; endgültig löschen geht am PC unter „Sicherungen & Papierkorb“
- **Neue Aufgabe** (auch am PC): Das Titelfeld ist gleich aktiv, am Handy auch die Tastatur offen; danach kommen Notizen, Gruppe und nächster Schritt
- **Alle Projekte** (auch am PC, dort oben „Projekte“): eine Zeile je Projekt auf einer gemeinsamen Zeitachse, aufklappbar zu den Aufgaben. Hinweise
  zeigen Überfälliges, heute Fälliges und Blockiertes; oben angetippt bleiben nur diese Aufgaben. Eine Aufgabe antippen öffnet sie in ihrem Projekt.
  Die Übersicht ändert nichts. Am Handy: Menü ⋮ oder Projektnamen gedrückt halten → „Alle Projekte im Gantt“
- **Projekt wechseln:** Projektnamen oben antippen öffnet das nächste Projekt, gedrückt halten zeigt die Liste. 2 Sekunden nach dem Wechsel
  startet der Abgleich
- **Gantt quer:** Dreht man das Handy, füllt das Gantt die ganze Seite. Die Zurück-Geste holt die Leisten zurück
- **Editor** füllt den ganzen Bildschirm. Die Zurück-Geste bricht ab, ohne zu speichern
- **Schriftgröße:** 25 % größer als am PC, dazu kommt die Schriftgröße aus den Android-Einstellungen (zusammen höchstens das Doppelte).
  Auch die Anzeigegröße von Android wirkt
- **Editor:** Zurück fragt nach, wenn noch etwas nicht gespeichert ist
- **Menü:** ⋮ öffnet eine ganze, scrollbare Seite; zurück mit dem Pfeil oder der Zurück-Geste
- **Gantt:** Links zeigen Symbole den Status. Einen Balken antippen zeigt unten ein Blatt mit Titel, Status, Terminen und nächstem Schritt, „Öffnen“ führt zum
  Editor. Name oder linke Spalte antippen öffnet ihn direkt
- **Finger:** antippen öffnet die Aufgabe, Balken gedrückt halten und ziehen verschiebt sie, zwei Finger zoomen
- **Installieren:** `dist/android/at.projektstatusboard.app-Signed.apk` aufs Handy kopieren und dort öffnen;
  Android fragt einmal, ob Apps aus dieser Quelle erlaubt sind. Das ist nur beim ersten Mal nötig
- **Updates:** Neue Versionen meldet die App nach dem Abgleich unter der Kopfzeile. „Installieren“ lädt sie aus OneDrive, danach bestätigt man nur noch
  das Fenster von Android. Beim ersten Update fragt Android einmal, ob das Projekt-Board Apps installieren darf
- Die Daten liegen im geschützten Speicher der App. Beim Deinstallieren werden sie gelöscht – vorher abgleichen oder exportieren.

### Abgleich mit OneDrive einrichten

Die App braucht einmalig eine eigene App-Registrierung bei Microsoft (persönliches Microsoft-Konto):

1. [entra.microsoft.com](https://entra.microsoft.com) → *App-Registrierungen* → *Neue Registrierung*.
   Verlangt Microsoft dafür ein Verzeichnis, vorher ein kostenloses Azure-Konto anlegen.
2. Name **Projekt-Status-Board** (so heißt später der Ordner in OneDrive), Kontotyp **Nur persönliche Microsoft-Konten**.
3. *Authentifizierung* → *Plattform hinzufügen* → **Mobile Anwendungen und Desktopanwendungen** →
   benutzerdefinierte Umleitungs-URI `projektstatusboard://auth`. Ein Geheimnis (Client Secret) ist nicht nötig.
4. Die *Anwendungs-ID (Client)* in der Handy-App unter ⋮ → „Abgleich mit OneDrive“ eintragen und anmelden.
5. Am PC warten, bis OneDrive den Ordner `Apps\Projekt-Status-Board` (deutsches Konto: `Anwendungen\Projekt-Status-Board`) zeigt (bei Bedarf in OneDrive selbst anlegen lassen,
   indem am Handy eine Aufgabe angelegt wird). Dann Rechtsklick auf das Symbol neben der Uhr →
   „Datenordner wählen …“ → diesen Ordner. Vorhandene Projekte werden auf Wunsch dorthin kopiert.

Die App darf nur auf diesen einen Ordner zugreifen (`Files.ReadWrite.AppFolder`), das Passwort sieht sie nie.
Abgeglichen wird beim Öffnen und Verlassen der App und kurz nach jeder Änderung, ohne Netz später.
Haben PC und Handy dasselbe Feld geändert, gilt die spätere Änderung. Legt OneDrive am PC eine Konfliktkopie
`tasks-<PC-Name>.json` an, wird sie beim nächsten Laden eingearbeitet und unter `backups/` aufgehoben.

### Android-App bauen und testen

Einmalig: `dotnet workload install android`, Android SDK und JDK
(`dotnet build desktop/ProjektStatusBoard.Android -t:InstallAndroidDependencies -p:AndroidSdkDirectory=… -p:JavaSdkDirectory=… -p:AcceptAndroidSDKLicenses=True`).
Pfade und Signaturschlüssel stehen in `desktop/ProjektStatusBoard.Android/local.props` (nicht im Repository).
**Schlüsseldatei und local.props sichern:** Nur damit lässt sich eine neue Version über die alte installieren.
Vor jeder neuen Version `ApplicationVersion` in der Projektdatei erhöhen, dann `npm run build:android`.

Ohne Microsoft-Konto testen: Debug-Version installieren, `node tests/fake-onedrive.mjs 3500` starten und im Emulator
`http://10.0.2.2:3500` in `files/test-server.txt` der App schreiben. Die Anmeldeadresse steht dann in `files/browser.txt`.

## Neue Version bereitstellen (Updates per Knopf)

1. Version erhöhen: `package.json`, `package-lock.json`, `desktop/Directory.Build.props` und `ApplicationVersion` im Android-Projekt
2. EXE nach `dist/desktop-<Version>` und APK nach `dist/android` bauen
3. `npm run publish:update -- "Was ist neu"`

Das legt beide Programme und `update.json` in den Ordner `_updates` im Datenordner. OneDrive überträgt ihn; der PC liest ihn dort,
das Handy lädt die APK über das angemeldete Konto. `update.json` enthält Prüfsummen und ist mit dem Schlüssel der Android-App
unterschrieben (Pfad und Kennwort nur in `local.props`). Ohne gültige Unterschrift wird nichts installiert. Wird der Schlüssel gewechselt,
muss `PublicKey` in `UpdateService.cs` neu gesetzt werden (`DevHost --update-key <local.props>`).

## Benutzung

`Projekt-Status-Board.exe` in einen eigenen Ordner legen, z. B. `Dokumente\Projekt-Board\`, und doppelklicken.
Beim ersten Start fragt Windows SmartScreen nach, weil die EXE nicht signiert ist:
„Weitere Informationen“ → „Trotzdem ausführen“.

Die Daten liegen im Ordner **`daten`** neben der EXE:

```
daten/
  Hauptprojekt/
    tasks.json            aktueller Stand
    history.jsonl         Änderungsprotokoll (jede Änderung mit Uhrzeit)
    backups/              Stand vom Tagesbeginn, dazu vor jedem Import / Wiederherstellen
  Linie 2/ …              weitere Projekte (Menü ⋮ → „Neues Projekt …“)
  _papierkorb/            gelöschte Projekte (Menü ⋮ → Papierkorb-Symbol bzw. „Dieses Projekt löschen …“)
```

Projekte lassen sich nach Rückfrage löschen, auch das Hauptprojekt. Der Ordner wird dabei nach
`daten/_papierkorb/<Projekt>_<Zeitpunkt>` verschoben; wiederherstellen lässt er sich über
Menü ⋮ → „Sicherungen & Papierkorb“. Demodaten gibt es nur beim allerersten Start.

### Datensicherheit

- **Beschädigte `tasks.json`:** wird nie überschrieben. Das Board fragt, mit welcher Sicherung es weitergehen soll.
- **Zwei Fenster oder Rechner auf demselben Datenordner:** Beim Speichern wird geprüft, ob sich der Stand geändert hat;
  beide Fassungen werden dann je Aufgabe und Feld zusammengeführt. Haben beide dasselbe Feld geändert, gilt die eigene Fassung.
- **Datei gerade gesperrt:** Änderungen werden zwischengespeichert und automatisch nachgeholt, auch nach einem Neustart.

**Umzug von der HTML-Version:** `public/projekt_status_aufgaben_board.html` im bisherigen Browser öffnen,
Menü ⋮ → „Export als JSON“, in der App
Menü ⋮ → „Backup importieren“. Der Import wird im Protokoll als „importiert“ vermerkt.

## Funktionen

- **Gleiche Bedienung wie am Handy:** Ansichten Liste, Gantt, Kanban, Tabelle und Projekte oben, Symbole statt Statustext.
  Ein Klick auf einen Balken zeigt die Angaben zur Aufgabe, ein Klick auf den Namen öffnet den Editor.
  „Abbrechen“ im Editor fragt nach, wenn etwas geändert wurde
- **Balken mit der Maus** verschieben, an den Rändern verlängern oder kürzen; Nachfolger ziehen mit (Esc bricht ab).
  Fertige Aufgaben (100 % oder „Erledigt“) bleiben stehen; ihre Termine lassen sich nur im Editor ändern
- **Rückgängig / Wiederholen** mit Strg+Z / Strg+Y (letzte 50 Änderungen seit dem Öffnen)
- **Erledigt trägt heute als Ende ein**, auch an Wochenenden und Feiertagen; beim Wiederöffnen kommen die alten Termine zurück
- **Alle Tage zählen gleich:** Verschieben und Verlängern überspringt keine Wochenenden oder Feiertage
- **Soll-Ist-Vergleich** gegen einen festgeschriebenen Plan und **kritischer Pfad** mit Puffer in Tagen
- **Terminplan als PDF** (A4 quer, Strg+P), mit den aktuellen Filtern
- **Farben** im Menü ⋮: „Blau & Orange“ (dunkel: „Nachtblau & Bernstein“) oder das bisherige Grün, jeweils hell und dunkel
- **Gantt-Chart** mit stufenlosem Zoom (Mausrad über der Zeitleiste oder Lupen-Knöpfe, Tage … Jahr); Umschalt + Mausrad scrollt seitwärts,
  Mausrad über der Aufgabenliste auf und ab
- **Gruppen** (Gruppe / Phase / Status) mit einklappbaren Sammelbalken, Drag & Drop zwischen Gruppen. Im Gantt stehen Gruppen mit wenig
  Fortschritt oben; Gruppen mit 100 % stehen unten, grau und zugeklappt (antippen klappt sie auf)
- **Abhängigkeiten** Ende → Anfang, mehrere Vorgänger, farbige Verbindungen (freigegeben / wartet / Konflikt)
- **Schnellerfassung** oben: nur Titel + Beschreibung, Zuordnung später („Eingang“)
- **KI-Rechtschreibprüfung**: Prompt + JSON in die Zwischenablage, Antwort der KI per „KI-Korrektur“ zurück
- **Tages- und Wochenbericht** mit Änderungsprotokoll, KI-Prompts „Bericht verbessern“ und „Auswerten“
- Kanban, Tabelle, Filter, Meilensteine, Verantwortliche, Import/Export (JSON, CSV), KI-Schnellimport

## Entwicklung

Voraussetzungen: .NET 11 SDK, dazu Node.js 22+ für CSS, Icons und Tests (nicht für das Programm selbst).

| Befehl | Zweck |
| --- | --- |
| `npm install` | einmalig: Werkzeuge laden |
| `npm run dev` | Oberfläche im Browser unter `http://127.0.0.1:3400/` (DevHost) |
| `npm test` | automatische Tests |
| `npm run build:app` | CSS und `dist/desktop/Projekt-Status-Board.exe` bauen |
| `npm run build:android` | `dist/android/…-Signed.apk` bauen |
| `npm run publish:update -- "Was ist neu"` | gebaute Version für Updates per Knopf bereitstellen |
| `npm run build:css` | Tailwind-CSS bauen (nach neuen Klassen nötig), `watch:css` automatisch |
| `node tools/fetch-icons.mjs NAME …` | Lucide-Icons nachladen, z. B. `calendar flag` |

Programmsymbol: `tools/app-icon.svg` ändern, dann `node tools/build-app-icon.mjs` (baut `app.ico`, braucht Microsoft Edge);
die Formen für Android stehen in `Resources/drawable/icon_foreground.xml`.

Die Scripts in `public/js` sind klassische `<script>`-Dateien (keine ES-Module) und teilen sich den globalen Scope;
die Reihenfolge der `<script>`-Tags ist wichtig. Tage sind immer Texte `JJJJ-MM-TT` in lokaler Zeit –
gerechnet wird nur mit den Funktionen aus `calendar.js`.

### API

| Methode | Pfad | |
| --- | --- | --- |
| GET | `/api/health` | Version, Datenordner |
| GET | `/api/overview` | alle Projekte mit ihren Aufgaben ohne Notizen, nur lesend |
| GET | `/api/projects` | Projekte mit Anzahl Aufgaben |
| GET | `/api/projects/<Projekt>/tasks` | Aufgaben und `revision` |
| PUT | `/api/projects/<Projekt>/tasks` | kompletten Stand speichern; Unterschiede werden protokolliert (`?reason=import` fasst zusammen). `?rev=<revision>`: 409 mit dem aktuellen Stand, wenn er sich inzwischen geändert hat |
| GET | `/api/projects/<Projekt>/backups` | Sicherungen |
| POST | `/api/projects/<Projekt>/restore` | `{"name": "tasks_….json"}` oder `{"tasks": […]}` als neuen Stand übernehmen |
| GET | `/api/trash` | gelöschte Projekte |
| POST | `/api/trash/restore` | `{"id": "…"}` zurückholen |
| DELETE | `/api/projects/<Projekt>` | Projekt in den Papierkorb (`daten/_papierkorb`) verschieben |
| GET | `/api/projects/<Projekt>/history?from=JJJJ-MM-TT&to=JJJJ-MM-TT` | Änderungsprotokoll |
| GET | `/api/update` | neue Version und Stand des Updates |
| POST | `/api/update/check`, `/api/update/install` | nach Updates suchen, installieren (Stand über GET) |

Nur Android: `GET /api/sync` (Stand), `POST /api/sync/run`, `/signin` (`{"clientId": "…"}`), `/signout`.

In der Desktop-App gibt es keinen Port: WebView2 reicht die Anfragen direkt an BoardCore. Der DevHost lauscht nur auf `127.0.0.1`.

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
