using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ProjektStatusBoard.Core;

/// <summary>
/// Gleicht alle Projekte mit dem App-Ordner in OneDrive ab.
/// Je Projekt merkt sich stateDir den letzten gemeinsamen Stand; damit lassen sich Änderungen beider Seiten
/// zusammenführen und Löschen von "noch nie dagewesen" unterscheiden.
/// </summary>
public sealed class CloudSync(BoardStore store, OneDriveClient cloud, string stateDir)
{
    private const string TasksFile = "tasks.json";
    private const string HistoryFile = "history.jsonl";
    private const int MaxAttempts = 5;

    private readonly SemaphoreSlim _running = new(1, 1);

    /// <summary>Neues Konto oder Abmeldung: der nächste Abgleich beginnt ohne gemeinsamen Stand (löscht nie etwas).</summary>
    public void Forget()
    {
        if (Directory.Exists(stateDir)) Directory.Delete(stateDir, recursive: true);
    }

    /// <returns>Namen der Projekte, deren lokaler Stand sich geändert hat</returns>
    public async Task<List<string>> RunAsync(CancellationToken ct = default)
    {
        await _running.WaitAsync(ct);
        try
        {
            var changed = new List<string>();
            var remote = (await cloud.ListAsync(null, ct)).Where(i => i.IsFolder && !BoardStore.IsReserved(i.Name))
                .ToDictionary(i => i.Name, StringComparer.OrdinalIgnoreCase);
            var local = store.ListProjects().Select(p => (string)p!["name"]!).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var states = LoadStates();

            // App-Ordner plötzlich leer (Ordner entfernt, anderes Konto): als Erstabgleich behandeln, nicht als "alles gelöscht"
            if (remote.Count == 0 && states.Count > 0)
            {
                Forget();
                states.Clear();
            }

            var errors = new List<string>();
            foreach (var name in local.Union(remote.Keys, StringComparer.OrdinalIgnoreCase).Union(states.Keys, StringComparer.OrdinalIgnoreCase).ToList())
            {
                try
                {
                    if (await SyncProjectAsync(name, remote.GetValueOrDefault(name), states.GetValueOrDefault(name), ct)) changed.Add(name);
                }
                catch (BoardDataException ex)
                {
                    errors.Add($"{name}: {ex.Message}"); // ein beschädigtes Projekt hält die anderen nicht auf
                }
            }
            if (errors.Count > 0) throw new CloudSyncException(string.Join(" · ", errors), changed);
            return changed;
        }
        finally
        {
            _running.Release();
        }
    }

    private async Task<bool> SyncProjectAsync(string project, CloudItem? folder, SyncState? state, CancellationToken ct)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return await SyncOnceAsync(project, folder, state, ct);
            }
            catch (Exception ex) when (attempt < MaxAttempts &&
                (ex is CloudConflictException or BoardConflictException || ex is HttpRequestException { StatusCode: HttpStatusCode.NotFound }))
            {
                // eine Seite wurde währenddessen geändert: mit den aktuellen Ständen noch einmal
                await Task.Delay(150 * attempt, ct);
                folder = (await cloud.ListAsync(null, ct)).FirstOrDefault(i => i.IsFolder && string.Equals(i.Name, project, StringComparison.OrdinalIgnoreCase));
                state = LoadStates().GetValueOrDefault(project);
            }
        }
    }

    private async Task<bool> SyncOnceAsync(string project, CloudItem? folder, SyncState? state, CancellationToken ct)
    {
        var files = folder is null ? [] : await cloud.ListAsync(folder.Id, ct);
        var remoteTasks = files.FirstOrDefault(f => f.Name == TasksFile);
        var remoteHistory = files.FirstOrDefault(f => f.Name == HistoryFile);
        var local = store.ReadSnapshot(project);

        if (local is null && remoteTasks is null)
        {
            DeleteState(project);
            return false;
        }
        if (state is not null && remoteTasks is null && local is not null && TaskMerge.SameTasks(local.Tasks, state.Base))
        {
            // auf einem anderen Gerät gelöscht, hier unverändert → auch hier in den Papierkorb
            store.DeleteProject(project);
            DeleteState(project);
            return true;
        }
        if (state is not null && local is null && folder is not null && remoteTasks!.ETag == state.TasksETag)
        {
            // hier gelöscht, in OneDrive unverändert → dort in denselben Papierkorb wie am PC
            await MoveToTrashAsync(folder, ct);
            DeleteState(project);
            return false;
        }

        var historyHash = store.HistoryHash(project);
        if (state is not null && local is not null && remoteTasks is not null && remoteTasks.ETag == state.TasksETag && local.Revision == state.LocalRevision &&
            (remoteHistory?.ETag ?? "") == state.HistoryETag && historyHash == state.HistoryHash)
        {
            return false; // auf beiden Seiten nichts Neues
        }
        // leeres Projekt vom ersten Start nicht hochladen
        if (state is null && remoteTasks is null && local!.Tasks.Count == 0) return false;

        // --- Aufgaben ---
        var remote = remoteTasks is null ? null : BoardStore.ParseTasks(await cloud.DownloadAsync(remoteTasks.Id, ct), $"{TasksFile} in OneDrive");
        var merged = remote is null ? local!.Tasks
            : local is null ? remote.Tasks
            : TaskMerge.Merge(state?.Base, local.Tasks, remote.Tasks);

        // --- Protokoll: alle Zeilen beider Seiten ---
        var remoteLines = remoteHistory is null ? [] : BoardStore.SplitLines(await cloud.DownloadAsync(remoteHistory.Id, ct));

        var changed = local is null || !TaskMerge.SameTasks(merged, local.Tasks);
        var (revision, lines) = store.ApplySynced(project, merged, local?.Revision ?? "", remoteLines);

        if (remote is null || !TaskMerge.SameTasks(merged, remote.Tasks))
        {
            var content = BoardStore.TasksToBytes(merged);
            remoteTasks = remoteTasks is null ? await cloud.CreateAsync(project, TasksFile, content, ct) : await cloud.ReplaceAsync(remoteTasks, content, ct);
        }
        // Zwischenstand sichern: scheitert nur noch das Protokoll, sind die Aufgaben trotzdem sauber abgeglichen
        SaveState(new SyncState(project, merged, remoteTasks!.ETag, revision, "", ""));

        if (lines.Count > 0 && !lines.SequenceEqual(remoteLines))
        {
            var content = BoardStore.JoinLines(lines);
            remoteHistory = remoteHistory is null ? await cloud.CreateAsync(project, HistoryFile, content, ct) : await cloud.ReplaceAsync(remoteHistory, content, ct);
        }
        SaveState(new SyncState(project, merged, remoteTasks.ETag, revision, remoteHistory?.ETag ?? "", BoardStore.HashLines(lines)));
        return changed;
    }

    // ------------------------------------------------------------------
    // Anhänge: hochgeladen wird im Hintergrund, geholt erst beim Ansehen (FetchAttachmentAsync)
    // ------------------------------------------------------------------

    private readonly object _tagLock = new();
    private string TagFile => Path.Combine(stateDir, "anhaenge.map");

    /// <param name="stop">true: nach der laufenden Datei aufhören, weil Aufgaben abzugleichen sind</param>
    public async Task SyncAttachmentsAsync(Func<bool> stop, CancellationToken ct)
    {
        var projects = store.ListProjects().Select(p => (string)p!["name"]!).Where(p => store.ListAttachments(p).Count > 0).ToList();
        foreach (var project in projects)
        {
            HashSet<string> used;
            try { used = store.UsedAttachments(project); }
            catch (BoardDataException) { continue; }
            if (await cloud.FindAsync(project, ct) is null) continue; // Projekt ist (noch) nicht in OneDrive
            var folder = await cloud.FindAsync($"{project}/{BoardStore.AttachmentDirName}", ct);
            var remote = (folder is null ? [] : await cloud.ListAsync(folder.Id, ct)).Where(i => !i.IsFolder)
                .ToDictionary(i => i.Name, StringComparer.OrdinalIgnoreCase);
            foreach (var file in store.ListAttachments(project))
            {
                if (stop()) return;
                var key = $"{project}/{file.Name}";
                if (remote.TryGetValue(file.Name, out var item))
                {
                    // am PC bearbeitet: die alte Fassung hier verwerfen, beim nächsten Ansehen kommt die neue
                    if (Tag(key) is { } known && known != item.CTag) file.Delete();
                    Remember(key, item.CTag);
                }
                else if (used.Contains(file.Name))
                {
                    try
                    {
                        await using var content = file.OpenRead();
                        Remember(key, (await cloud.UploadAsync($"{project}/{BoardStore.AttachmentDirName}", file.Name, content, ct)).CTag);
                    }
                    catch (CloudConflictException) { } // gerade eben schon hochgeladen
                }
                else if (file.LastWriteTimeUtc < DateTime.UtcNow.AddDays(-1))
                {
                    file.Delete(); // gehört zu keiner Aufgabe mehr und liegt auch nicht in OneDrive
                }
            }
        }
    }

    /// <returns>false: die Datei liegt (noch) nicht in OneDrive</returns>
    public async Task<bool> FetchAttachmentAsync(string project, string file, CancellationToken ct)
    {
        if (await cloud.FindAsync($"{project}/{BoardStore.AttachmentDirName}/{file}", ct) is not { } item) return false;
        await cloud.DownloadAsync(item.Id, content => store.WriteAttachment(project, file, content, long.MaxValue), ct);
        Remember($"{project}/{file}", item.CTag);
        return true;
    }

    private JsonObject Tags()
    {
        try { return File.Exists(TagFile) && JsonNode.Parse(File.ReadAllBytes(TagFile)) is JsonObject o ? o : []; }
        catch (JsonException) { return []; }
    }

    private string? Tag(string key) { lock (_tagLock) return (string?)Tags()[key]; }

    private void Remember(string key, string tag)
    {
        lock (_tagLock)
        {
            var tags = Tags();
            if ((string?)tags[key] == tag) return;
            tags[key] = tag;
            BoardStore.WriteFileAtomic(TagFile, tags.ToJsonString());
        }
    }

    private async Task MoveToTrashAsync(CloudItem folder, CancellationToken ct)
    {
        var trash = (await cloud.ListAsync(null, ct)).FirstOrDefault(i => i.IsFolder && i.Name == BoardStore.TrashDirName)
                    ?? await cloud.CreateFolderAsync(BoardStore.TrashDirName, ct);
        await cloud.MoveAsync(folder, trash.Id, $"{folder.Name}_{DateTime.UtcNow.ToString(BoardStore.TrashStamp, CultureInfo.InvariantCulture)}", ct);
    }

    // ------------------------------------------------------------------
    // letzter gemeinsamer Stand je Projekt
    // ------------------------------------------------------------------

    private sealed record SyncState(string Project, JsonArray Base, string TasksETag, string LocalRevision, string HistoryETag, string HistoryHash);

    private string StateFile(string project) =>
        Path.Combine(stateDir, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(project.ToLowerInvariant())))[..24] + ".json");

    private Dictionary<string, SyncState> LoadStates()
    {
        var result = new Dictionary<string, SyncState>(StringComparer.OrdinalIgnoreCase);
        if (!Directory.Exists(stateDir)) return result;
        foreach (var file in Directory.GetFiles(stateDir, "*.json"))
        {
            try
            {
                if (JsonNode.Parse(File.ReadAllBytes(file)) is not JsonObject o || o["base"] is not JsonArray list) continue;
                var name = (string)o["project"]!;
                result[name] = new SyncState(name, list, (string?)o["tasksETag"] ?? "", (string?)o["localRevision"] ?? "", (string?)o["historyETag"] ?? "", (string?)o["historyHash"] ?? "");
            }
            catch (JsonException)
            {
                // nicht lesbar: dieses Projekt wird wie beim ersten Mal abgeglichen
            }
        }
        return result;
    }

    private void SaveState(SyncState s) => BoardStore.WriteFileAtomic(StateFile(s.Project), new JsonObject
    {
        ["project"] = s.Project, ["base"] = s.Base.DeepClone(), ["tasksETag"] = s.TasksETag,
        ["localRevision"] = s.LocalRevision, ["historyETag"] = s.HistoryETag, ["historyHash"] = s.HistoryHash
    }.ToJsonString());

    private void DeleteState(string project)
    {
        if (Directory.Exists(stateDir)) File.Delete(StateFile(project));
    }
}

/// <summary>Einzelne Projekte konnten nicht abgeglichen werden, die übrigen schon.</summary>
public sealed class CloudSyncException(string message, List<string> changed) : Exception(message)
{
    public List<string> Changed => changed;
}
