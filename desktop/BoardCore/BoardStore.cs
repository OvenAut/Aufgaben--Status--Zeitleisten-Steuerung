using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ProjektStatusBoard.Core;

/// <summary>tasks.json ist vorhanden, kann aber nicht gelesen werden – darf dann auf keinen Fall überschrieben werden.</summary>
/// <param name="damaged">true: Inhalt defekt; false: Datei nur gerade gesperrt / kein Zugriff</param>
public sealed class BoardDataException(string message, bool damaged, Exception? inner = null) : Exception(message, inner)
{
    public bool Damaged => damaged;
}

/// <summary>Der gespeicherte Stand hat sich geändert, seit die Oberfläche ihn geladen hat.</summary>
public sealed class BoardConflictException(BoardSnapshot? current) : Exception("Der gespeicherte Stand wurde inzwischen geändert")
{
    public BoardSnapshot? Current => current;
}

/// <param name="Revision">Prüfsumme des Dateiinhalts; "" = es gibt noch keine Datei</param>
public sealed record BoardSnapshot(JsonArray Tasks, string Revision);

/// <summary>
/// Datenablage des Boards:
/// daten/&lt;Projekt&gt;/tasks.json, history.jsonl (Änderungsprotokoll), backups/tasks_JJJJ-MM-TT.json, anhaenge/ (BoardStore.Attachments.cs),
/// gelöschte Projekte unter daten/_papierkorb/&lt;Projekt&gt;_&lt;Zeitpunkt&gt;.
/// </summary>
public sealed partial class BoardStore
{
    public const string DefaultProject = "Hauptprojekt";
    public const string TrashDirName = "_papierkorb";

    /// <summary>Ordner im Datenordner, die keine Projekte sind</summary>
    public static bool IsReserved(string name) =>
        name.Equals(TrashDirName, StringComparison.OrdinalIgnoreCase) || name.Equals(UpdateService.DirName, StringComparison.OrdinalIgnoreCase);

    // Soll-Termine ("Plan festschreiben"): nicht einzeln protokollieren, sonst wäre der Tagesbericht voll davon
    private static readonly HashSet<string> QuietFields = ["plannedStart", "plannedEnd", "openStart", "openEnd"];

    // reine Verwaltungsfelder – werden nicht als inhaltliche Änderung protokolliert
    private static readonly HashSet<string> UntrackedFields =
        ["updatedAt", "createdAt", "statusChangedAt", "doneAt", "blockedSince", "prevStatus"];

    private static readonly JsonSerializerOptions FileJson = new()
    {
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping // Umlaute lesbar speichern
    };

    private static readonly JsonSerializerOptions LineJson = new()
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };

    private readonly object _lock = new();
    private readonly Func<DateTime> _clock;

    public string DataDir { get; }

    /// <summary>Beim ersten Start Demodaten anbieten (am Handy nicht – sie würden sonst in OneDrive landen).</summary>
    public bool DemoData { get; init; } = true;

    public BoardStore(string dataDir, Func<DateTime>? clock = null)
    {
        DataDir = Path.GetFullPath(dataDir);
        _clock = clock ?? (() => DateTime.UtcNow);
        Directory.CreateDirectory(DataDir);
    }

    // ------------------------------------------------------------------
    // Datenordner bestimmen
    // ------------------------------------------------------------------

    /// <summary>
    /// Standard: Ordner "daten" neben dem Programm. Ist der nicht beschreibbar (z. B. C:\Programme),
    /// wird %APPDATA%\Projekt-Status-Board\daten verwendet.
    /// </summary>
    public static string ResolveDataDir(string baseDir, string? explicitDir = null)
    {
        if (!string.IsNullOrWhiteSpace(explicitDir)) return Path.GetFullPath(explicitDir);
        var preferred = Path.Combine(baseDir, "daten");
        try
        {
            Directory.CreateDirectory(preferred);
            var probe = Path.Combine(preferred, $".schreibtest_{Environment.ProcessId}");
            File.WriteAllText(probe, "");
            File.Delete(probe);
            return preferred;
        }
        catch (Exception)
        {
            var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            if (string.IsNullOrEmpty(appData)) appData = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            return Path.Combine(appData, "Projekt-Status-Board", "daten");
        }
    }

    // ------------------------------------------------------------------
    // Hilfen
    // ------------------------------------------------------------------

    private string NowIso() => _clock().ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    private string LocalDay() => _clock().ToLocalTime().ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static string LocalDayOf(string iso) =>
        DateTime.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var utc)
            ? utc.ToLocalTime().ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
            : "";

    /// <summary>Projektnamen auf einen sicheren Ordnernamen abbilden.</summary>
    public static string SafeProjectName(string? name)
    {
        var raw = (name ?? DefaultProject).Trim();
        var sb = new StringBuilder(raw.Length);
        foreach (var c in raw) sb.Append(c < 0x20 || "<>:\"/\\|?*".Contains(c) ? '_' : c);
        var safe = sb.ToString();
        var dots = 0;
        while (dots < safe.Length && safe[dots] == '.') dots++;
        if (dots > 0) safe = "_" + safe[dots..];
        if (safe.Length > 120) safe = safe[..120];
        return safe.Length == 0 ? DefaultProject : safe;
    }

    private string ProjectDir(string project) => Path.Combine(DataDir, SafeProjectName(project));

    internal static void WriteFileAtomic(string file, string content)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        var tmp = $"{file}.{Environment.ProcessId}.tmp";
        using (var stream = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            stream.Write(new UTF8Encoding(false).GetBytes(content));
            stream.Flush(flushToDisk: true); // erst sicher auf der Platte, dann umbenennen (Stromausfall)
        }
        WithRetry(() => { File.Move(tmp, file, overwrite: true); return true; });
    }

    // Virenscanner und Cloud-Abgleich (OneDrive …) sperren Dateien oft nur für Sekundenbruchteile
    private static T WithRetry<T>(Func<T> action)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return action();
            }
            catch (Exception ex) when (attempt < 5 && ex is (IOException or UnauthorizedAccessException) and not (FileNotFoundException or DirectoryNotFoundException))
            {
                Thread.Sleep(40 * attempt);
            }
        }
    }

    private static string RevisionOf(byte[] content) => Convert.ToHexString(SHA256.HashData(content))[..16];

    // null/fehlend und "" gelten als gleich
    private static bool SameValue(JsonNode? a, JsonNode? b) =>
        JsonNode.DeepEquals(a ?? JsonValue.Create(""), b ?? JsonValue.Create(""));

    private static string? StringOf(JsonObject task, string field) =>
        task[field] is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    // ------------------------------------------------------------------
    // Lesen
    // ------------------------------------------------------------------

    public JsonArray? ReadTasks(string project) => ReadSnapshot(project)?.Tasks;

    /// <summary>Aktueller Stand; null, wenn es das Projekt nicht gibt.</summary>
    /// <exception cref="BoardDataException">Datei vorhanden, aber defekt oder gesperrt</exception>
    public BoardSnapshot? ReadSnapshot(string project) => ReadTaskFile(Path.Combine(ProjectDir(project), "tasks.json"));

    private static BoardSnapshot? ReadTaskFile(string file)
    {
        byte[] bytes;
        try
        {
            bytes = WithRetry(() => File.ReadAllBytes(file));
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            return null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            throw new BoardDataException($"{Path.GetFileName(file)} kann gerade nicht gelesen werden: {ex.Message}", false, ex);
        }
        return ParseTasks(bytes, Path.GetFileName(file));
    }

    /// <param name="name">Bezeichnung für Fehlermeldungen</param>
    internal static BoardSnapshot ParseTasks(byte[] bytes, string name)
    {
        try
        {
            var span = bytes.AsSpan();
            if (span.StartsWith("\uFEFF"u8)) span = span[3..];
            if (JsonNode.Parse(span) is JsonArray tasks && tasks.All(t => t is JsonObject)) return new BoardSnapshot(tasks, RevisionOf(bytes));
        }
        catch (JsonException ex)
        {
            throw new BoardDataException($"{name} ist beschädigt", true, ex);
        }
        throw new BoardDataException($"{name} enthält keine Aufgabenliste", true);
    }

    internal static byte[] TasksToBytes(JsonArray tasks) => new UTF8Encoding(false).GetBytes(tasks.ToJsonString(FileJson));

    private static int? CountTasks(string file)
    {
        try { return ReadTaskFile(file)?.Tasks.Count; }
        catch (BoardDataException) { return null; }
    }

    public JsonArray ListProjects()
    {
        var result = new List<(string Name, int Count, DateTime Modified)>();
        if (Directory.Exists(DataDir))
        {
            foreach (var dir in Directory.GetDirectories(DataDir))
            {
                var name = Path.GetFileName(dir);
                var file = Path.Combine(dir, "tasks.json");
                if (IsReserved(name) || !File.Exists(file)) continue;
                result.Add((name, CountTasks(file) ?? 0, File.GetLastWriteTimeUtc(file)));
            }
        }
        var array = new JsonArray();
        foreach (var p in result.OrderBy(p => p.Name, StringComparer.Create(CultureInfo.GetCultureInfo("de-DE"), true)))
        {
            array.Add(new JsonObject
            {
                ["name"] = p.Name,
                ["tasks"] = p.Count,
                ["updatedAt"] = p.Modified.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture)
            });
        }
        return array;
    }

    /// <summary>Alle Projekte mit ihren Aufgaben für die Übersicht, ohne Notizen. Liest nur und ändert keine Datei.</summary>
    public JsonArray Overview()
    {
        var projects = ListProjects();
        foreach (var project in projects.OfType<JsonObject>())
        {
            var list = new JsonArray();
            try
            {
                foreach (var task in ReadTasks((string)project["name"]!) ?? [])
                {
                    if (task?.DeepClone() is not JsonObject copy) continue;
                    copy.Remove("notes");
                    list.Add(copy);
                }
            }
            catch (BoardDataException ex)
            {
                project["error"] = ex.Message;
            }
            project["tasks"] = list;
        }
        return projects;
    }

    /// <summary>Erster Start: noch nie ein Projekt angelegt oder gelöscht → Hauptprojekt mit Demodaten.</summary>
    public bool IsFirstStart() =>
        DemoData && ListProjects().Count == 0 && !Directory.Exists(Path.Combine(DataDir, TrashDirName));

    public JsonArray ReadHistory(string project, string? from, string? to)
    {
        var result = new JsonArray();
        var file = Path.Combine(ProjectDir(project), "history.jsonl");
        if (!File.Exists(file)) return result;
        foreach (var line in File.ReadLines(file))
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            try
            {
                if (JsonNode.Parse(line) is not JsonObject entry) continue;
                var day = LocalDayOf(StringOf(entry, "ts") ?? "");
                if ((string.IsNullOrEmpty(from) || string.CompareOrdinal(day, from) >= 0) &&
                    (string.IsNullOrEmpty(to) || string.CompareOrdinal(day, to) <= 0))
                {
                    result.Add(entry);
                }
            }
            catch (JsonException)
            {
                // defekte Zeile überspringen
            }
        }
        return result;
    }

    // ------------------------------------------------------------------
    // Schreiben
    // ------------------------------------------------------------------

    /// <summary>
    /// Vergleicht alten und neuen Stand, setzt Zeitstempel (Programmzeit) und liefert die Protokolleinträge.
    /// reason "import"/"reset"/"restore": nur "importiert" protokollieren, keine Zeitstempel erfinden.
    /// </summary>
    internal List<JsonObject> DiffAndStamp(JsonArray oldTasks, JsonArray newTasks, string nowIso, string? reason)
    {
        var bulk = reason is "import" or "reset" or "restore";
        var oldById = new Dictionary<string, JsonObject>();
        foreach (var node in oldTasks)
        {
            if (node is JsonObject o && StringOf(o, "id") is { } id) oldById.TryAdd(id, o);
        }
        var newIds = new HashSet<string>();
        var entries = new List<JsonObject>();

        foreach (var node in newTasks)
        {
            if (node is not JsonObject t) continue;
            var id = StringOf(t, "id") ?? "";
            newIds.Add(id);
            oldById.TryGetValue(id, out var before);

            if (before is null || (bulk && StringOf(before, "title") != StringOf(t, "title")))
            {
                // neu – oder beim Import eine andere Aufgabe mit zufällig gleicher ID
                if (!bulk)
                {
                    if (string.IsNullOrEmpty(StringOf(t, "createdAt"))) t["createdAt"] = nowIso;
                    if (string.IsNullOrEmpty(StringOf(t, "statusChangedAt"))) t["statusChangedAt"] = nowIso;
                    if (StringOf(t, "status") == "Erledigt" && string.IsNullOrEmpty(StringOf(t, "doneAt"))) t["doneAt"] = nowIso;
                    if (StringOf(t, "status") == "Blockiert" && string.IsNullOrEmpty(StringOf(t, "blockedSince"))) t["blockedSince"] = nowIso;
                }
                t["updatedAt"] = nowIso;
                entries.Add(Entry(nowIso, t, bulk ? "importiert" : "erstellt",
                    [new JsonObject { ["field"] = "status", ["from"] = null, ["to"] = t["status"]?.DeepClone() }]));
                continue;
            }

            // vom Programm vergebene Zeitstempel bleiben erhalten, auch wenn die Oberfläche sie nicht mitschickt
            foreach (var field in UntrackedFields)
            {
                if (!t.ContainsKey(field) && before.ContainsKey(field)) t[field] = before[field]?.DeepClone();
            }

            var changes = new JsonArray();
            var fields = new List<string>();
            foreach (var kv in before) fields.Add(kv.Key);
            foreach (var kv in t) if (!fields.Contains(kv.Key)) fields.Add(kv.Key);
            foreach (var field in fields)
            {
                if (UntrackedFields.Contains(field) || QuietFields.Contains(field)) continue;
                if (!SameValue(before[field], t[field]))
                {
                    changes.Add(new JsonObject
                    {
                        ["field"] = field,
                        ["from"] = before[field]?.DeepClone(),
                        ["to"] = t[field]?.DeepClone()
                    });
                }
            }
            if (changes.Count == 0) continue;
            if (bulk)
            {
                entries.Add(Entry(nowIso, t, "importiert", []));
                continue;
            }

            t["updatedAt"] = nowIso;
            if (changes.Any(c => c?["field"]?.GetValue<string>() == "status"))
            {
                // Statuswechsel immer mit Programmzeit festhalten
                var status = StringOf(t, "status");
                var prev = StringOf(before, "status");
                t["prevStatus"] = prev ?? "";
                t["statusChangedAt"] = nowIso;
                t["doneAt"] = status == "Erledigt" ? (prev == "Erledigt" ? before["doneAt"]?.DeepClone() : nowIso) : "";
                t["blockedSince"] = status == "Blockiert" ? (prev == "Blockiert" ? before["blockedSince"]?.DeepClone() : nowIso) : "";
            }
            entries.Add(Entry(nowIso, t, "geändert", changes));
        }

        foreach (var (id, task) in oldById)
        {
            if (!newIds.Contains(id)) entries.Add(Entry(nowIso, task, "gelöscht", []));
        }
        return entries;
    }

    private static JsonObject Entry(string ts, JsonObject task, string action, JsonArray changes) => new()
    {
        ["ts"] = ts,
        ["taskId"] = task["id"]?.DeepClone(),
        ["title"] = task["title"]?.DeepClone(),
        ["action"] = action,
        ["changes"] = changes
    };

    /// <param name="baseRevision">Stand, auf dem die Änderung beruht (null = nicht prüfen)</param>
    /// <exception cref="BoardConflictException">inzwischen wurde ein anderer Stand gespeichert</exception>
    /// <exception cref="BoardDataException">vorhandene Datei nicht lesbar – es wird nichts überschrieben</exception>
    public (JsonArray Tasks, int Logged, string Revision) SaveTasks(string project, JsonArray newTasks, string? reason = null, string? baseRevision = null)
    {
        lock (_lock)
        {
            var dir = ProjectDir(project);
            var current = ReadSnapshot(project);
            if (baseRevision is not null && baseRevision != (current?.Revision ?? "")) throw new BoardConflictException(current);
            var oldTasks = current?.Tasks ?? [];
            var entries = DiffAndStamp(oldTasks, newTasks, NowIso(), reason);

            // Tagessicherung: der erste Stand des Tages bleibt erhalten
            var backup = Path.Combine(dir, "backups", $"tasks_{LocalDay()}.json");
            if (oldTasks.Count > 0 && !File.Exists(backup)) WriteFileAtomic(backup, oldTasks.ToJsonString(FileJson));

            // Import, Demodaten und Wiederherstellen ersetzen alles – den Stand unmittelbar davor zusätzlich aufheben
            if (reason is "import" or "reset" or "restore" && oldTasks.Count > 0) CopyCurrentToBackups(dir, "vorher");

            var content = newTasks.ToJsonString(FileJson);
            WriteFileAtomic(Path.Combine(dir, "tasks.json"), content);
            if (entries.Count > 0)
            {
                var sb = new StringBuilder();
                foreach (var e in entries) sb.Append(e.ToJsonString(LineJson)).Append('\n');
                WithRetry(() => { File.AppendAllText(Path.Combine(dir, "history.jsonl"), sb.ToString(), new UTF8Encoding(false)); return true; });
            }
            return (newTasks, entries.Count, RevisionOf(new UTF8Encoding(false).GetBytes(content)));
        }
    }

    // ------------------------------------------------------------------
    // Abgleich mit OneDrive
    // ------------------------------------------------------------------

    internal static List<string> SplitLines(byte[] content) =>
        [.. Encoding.UTF8.GetString(content).TrimStart('\uFEFF').Split('\n').Select(l => l.TrimEnd('\r')).Where(l => l.Length > 0)];

    internal static byte[] JoinLines(List<string> lines) => new UTF8Encoding(false).GetBytes(string.Concat(lines.Select(l => l + "\n")));

    internal static string HashLines(List<string> lines) => lines.Count == 0 ? "" : RevisionOf(JoinLines(lines));

    private static List<string> ReadHistoryLines(string file) => File.Exists(file) ? SplitLines(WithRetry(() => File.ReadAllBytes(file))) : [];

    internal string HistoryHash(string project) => HashLines(ReadHistoryLines(Path.Combine(ProjectDir(project), "history.jsonl")));

    /// <summary>
    /// Übernimmt einen zusammengeführten Stand unverändert: Zeitstempel und Protokoll stammen von dem Gerät,
    /// auf dem die Änderung gemacht wurde.
    /// </summary>
    internal (string Revision, List<string> History) ApplySynced(string project, JsonArray tasks, string baseRevision, List<string> otherHistory)
    {
        lock (_lock)
        {
            var dir = ProjectDir(project);
            var current = ReadSnapshot(project);
            if (baseRevision != (current?.Revision ?? "")) throw new BoardConflictException(current);
            var revision = baseRevision;
            if (current is null || !TaskMerge.SameTasks(current.Tasks, tasks))
            {
                var backup = Path.Combine(dir, "backups", $"tasks_{LocalDay()}.json");
                if (current?.Tasks.Count > 0 && !File.Exists(backup)) WriteFileAtomic(backup, current.Tasks.ToJsonString(FileJson));
                WriteFileAtomic(Path.Combine(dir, "tasks.json"), tasks.ToJsonString(FileJson));
                revision = RevisionOf(TasksToBytes(tasks));
            }
            var historyFile = Path.Combine(dir, "history.jsonl");
            var own = ReadHistoryLines(historyFile);
            var lines = MergeHistory(own, otherHistory);
            if (!lines.SequenceEqual(own)) WriteFileAtomic(historyFile, Encoding.UTF8.GetString(JoinLines(lines)));
            return (revision, lines);
        }
    }

    // jede Zeile einmal, nach Zeitpunkt geordnet
    private static List<string> MergeHistory(List<string> own, List<string> other)
    {
        var known = other.ToHashSet(StringComparer.Ordinal);
        var extra = own.Where(l => !known.Contains(l)).ToList();
        return extra.Count == 0 ? other : [.. other.Concat(extra).OrderBy(TimestampOf, StringComparer.Ordinal)];
    }

    private static string TimestampOf(string line)
    {
        try { return JsonNode.Parse(line) is JsonObject o ? StringOf(o, "ts") ?? "" : ""; }
        catch (JsonException) { return ""; }
    }

    /// <summary>
    /// OneDrive legt bei gleichzeitigen Änderungen eine Kopie "tasks-&lt;PC-Name&gt;.json" an. Sie wird eingearbeitet
    /// (je Aufgabe gilt die zuletzt bearbeitete Fassung) und unter backups/ aufgehoben.
    /// </summary>
    public int MergeConflictCopies(string project)
    {
        lock (_lock)
        {
            var dir = ProjectDir(project);
            if (!Directory.Exists(dir)) return 0;
            var copies = Directory.GetFiles(dir, "tasks-*.json");
            var done = 0;
            foreach (var copy in copies)
            {
                try
                {
                    var current = ReadSnapshot(project);
                    if (current is null || ReadTaskFile(copy) is not { } other) continue;
                    ApplySynced(project, TaskMerge.Merge(null, other.Tasks, current.Tasks), current.Revision, []);
                    var backups = Path.Combine(dir, "backups");
                    Directory.CreateDirectory(backups);
                    File.Move(copy, Path.Combine(backups, $"tasks_{_clock().ToLocalTime().ToString("yyyy-MM-dd_HH-mm-ss-fff", CultureInfo.InvariantCulture)}_konflikt.json"), overwrite: true);
                    done++;
                }
                catch (Exception ex) when (ex is BoardDataException or IOException or UnauthorizedAccessException)
                {
                    // Kopie noch nicht vollständig geladen oder gesperrt: beim nächsten Laden wieder versuchen
                }
            }
            foreach (var copy in done > 0 ? Directory.GetFiles(dir, "history-*.jsonl") : [])
            {
                try
                {
                    var file = Path.Combine(dir, "history.jsonl");
                    WriteFileAtomic(file, Encoding.UTF8.GetString(JoinLines(MergeHistory(ReadHistoryLines(file), ReadHistoryLines(copy)))));
                    File.Delete(copy); // jede Zeile steht jetzt in history.jsonl
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
            }
            return done;
        }
    }

    // ------------------------------------------------------------------
    // Sicherungen
    // ------------------------------------------------------------------

    private void CopyCurrentToBackups(string dir, string suffix)
    {
        var source = Path.Combine(dir, "tasks.json");
        if (!File.Exists(source)) return;
        var backups = Path.Combine(dir, "backups");
        Directory.CreateDirectory(backups);
        var stamp = _clock().ToLocalTime().ToString("yyyy-MM-dd_HH-mm-ss-fff", CultureInfo.InvariantCulture);
        File.Copy(source, Path.Combine(backups, $"tasks_{stamp}_{suffix}.json"), overwrite: true);
    }

    /// <summary>Vorhandene Sicherungen, neueste zuerst; tasks = null bei nicht lesbaren Dateien.</summary>
    public JsonArray ListBackups(string project)
    {
        var result = new JsonArray();
        var dir = Path.Combine(ProjectDir(project), "backups");
        if (!Directory.Exists(dir)) return result;
        foreach (var file in Directory.GetFiles(dir, "tasks_*.json").OrderByDescending(Path.GetFileName, StringComparer.Ordinal))
        {
            result.Add(new JsonObject { ["name"] = Path.GetFileName(file), ["tasks"] = CountTasks(file) });
        }
        return result;
    }

    /// <summary>Stellt eine Sicherung wieder her; null, wenn es sie nicht gibt.</summary>
    public (JsonArray Tasks, int Logged, string Revision)? RestoreBackup(string project, string name)
    {
        lock (_lock)
        {
            // nur Namen aus der eigenen Liste zulassen (keine Pfade)
            if (!ListBackups(project).Any(b => b?["name"]?.GetValue<string>() == name)) return null;
            var backup = ReadTaskFile(Path.Combine(ProjectDir(project), "backups", name));
            return backup is null ? null : ReplaceTasks(project, backup.Tasks);
        }
    }

    /// <summary>
    /// Ersetzt den Stand vollständig – auch dann, wenn tasks.json beschädigt ist.
    /// Die beschädigte Datei bleibt unter backups/ erhalten.
    /// </summary>
    public (JsonArray Tasks, int Logged, string Revision) ReplaceTasks(string project, JsonArray tasks)
    {
        lock (_lock)
        {
            try
            {
                ReadSnapshot(project);
            }
            catch (BoardDataException ex) when (ex.Damaged)
            {
                var dir = ProjectDir(project);
                CopyCurrentToBackups(dir, "defekt");
                File.Delete(Path.Combine(dir, "tasks.json"));
            }
            return SaveTasks(project, tasks, "restore");
        }
    }

    // ------------------------------------------------------------------
    // Papierkorb
    // ------------------------------------------------------------------

    public JsonArray ListTrash()
    {
        var result = new JsonArray();
        var trash = Path.Combine(DataDir, TrashDirName);
        if (!Directory.Exists(trash)) return result;
        foreach (var dir in Directory.GetDirectories(trash).OrderByDescending(d => Path.GetFileName(d)[Math.Max(0, Path.GetFileName(d).Length - TrashStamp.Length)..], StringComparer.Ordinal))
        {
            var id = Path.GetFileName(dir);
            var (name, deletedAt) = SplitTrashId(id);
            result.Add(new JsonObject
            {
                ["id"] = id,
                ["name"] = name,
                ["deletedAt"] = deletedAt?.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture),
                ["tasks"] = CountTasks(Path.Combine(dir, "tasks.json"))
            });
        }
        return result;
    }

    internal const string TrashStamp = "yyyy-MM-dd-HH-mm-ss";

    private static (string Name, DateTime? DeletedAt) SplitTrashId(string id)
    {
        var cut = id.Length - TrashStamp.Length - 1;
        return cut > 0 && id[cut] == '_' &&
               DateTime.TryParseExact(id[(cut + 1)..], TrashStamp, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var at)
            ? (id[..cut], at)
            : (id, null);
    }

    /// <summary>
    /// Holt ein gelöschtes Projekt zurück und liefert seinen Namen; null, wenn es nicht im Papierkorb liegt.
    /// Gibt es den Namen schon wieder, wird "(wiederhergestellt)" angehängt.
    /// </summary>
    public string? RestoreProject(string id)
    {
        lock (_lock)
        {
            if (!ListTrash().Any(t => t?["id"]?.GetValue<string>() == id)) return null;
            var original = SplitTrashId(id).Name;
            var name = original;
            for (var i = 1; Directory.Exists(Path.Combine(DataDir, name)); i++)
            {
                name = $"{original} (wiederhergestellt{(i > 1 ? $" {i}" : "")})";
            }
            Directory.Move(Path.Combine(DataDir, TrashDirName, id), Path.Combine(DataDir, name));
            return name;
        }
    }

    /// <summary>Projekt in den Papierkorb verschieben. Liefert den Zielordner oder null, wenn es das Projekt nicht gibt.</summary>
    public string? DeleteProject(string project)
    {
        lock (_lock)
        {
            var dir = ProjectDir(project);
            var name = Path.GetFileName(dir);
            if (IsReserved(name) || !Directory.Exists(dir)) return null;
            var stamp = _clock().ToUniversalTime().ToString(TrashStamp, CultureInfo.InvariantCulture);
            var target = Path.Combine(DataDir, TrashDirName, $"{name}_{stamp}");
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            Directory.Move(dir, target);
            return target;
        }
    }
}
