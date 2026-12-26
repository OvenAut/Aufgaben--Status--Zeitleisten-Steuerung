using System.Text.Json.Nodes;

namespace ProjektStatusBoard.Core;

/// <summary>
/// Führt zwei Stände eines Projekts zusammen (Handy ↔ OneDrive, Konfliktkopien).
/// Dieselben Regeln wie mergeTasks() in public/js/storage.js, mit einem Unterschied: Haben beide Seiten
/// dasselbe Feld geändert, gilt hier die zuletzt bearbeitete Aufgabe (updatedAt), denn niemand sitzt davor.
/// </summary>
public static class TaskMerge
{
    // vom Programm vergebene Zeitstempel – keine inhaltliche Änderung
    private static readonly string[] StatusStamps = ["statusChangedAt", "doneAt", "blockedSince", "prevStatus"];
    private const string Attachments = "attachments";
    private static readonly HashSet<string> StampFields = ["createdAt", "updatedAt", .. StatusStamps];

    /// <param name="baseTasks">letzter gemeinsamer Stand; null = unbekannt, dann geht keine Aufgabe verloren</param>
    public static JsonArray Merge(JsonArray? baseTasks, JsonArray mine, JsonArray theirs)
    {
        var b = ById(baseTasks ?? []);
        var m = ById(mine);
        var t = ById(theirs);

        // Reihenfolge: gilt die der Gegenseite, außer sie wurde hier umsortiert
        var baseIds = b.Keys.Where(m.ContainsKey).ToList();
        var mineReordered = baseTasks is not null && !m.Keys.Where(b.ContainsKey).SequenceEqual(baseIds);
        var ids = (mineReordered ? m.Keys.Concat(t.Keys) : t.Keys.Concat(m.Keys)).Distinct();

        var result = new JsonArray();
        foreach (var id in ids)
        {
            var merged = MergeOne(b.GetValueOrDefault(id), m.GetValueOrDefault(id), t.GetValueOrDefault(id));
            if (merged is not null) result.Add(merged);
        }
        return result;
    }

    public static bool SameTasks(JsonArray a, JsonArray b) => JsonNode.DeepEquals(a, b);

    private static JsonObject? MergeOne(JsonObject? b, JsonObject? m, JsonObject? t)
    {
        if (m is null || t is null)
        {
            // auf einer Seite gelöscht: nur übernehmen, wenn die andere Seite nichts daran geändert hat
            var left = (m ?? t)!;
            return b is not null && ChangedFields(b, left).Count == 0 ? null : Clone(left);
        }
        var mineNewer = string.CompareOrdinal(Text(m, "updatedAt"), Text(t, "updatedAt")) > 0;
        if (b is null)
        {
            var newer = Clone(mineNewer ? m : t);
            MergeAttachments(null, m, t, newer);
            return newer;
        }

        var mineChanged = ChangedFields(b, m);
        var theirsChanged = ChangedFields(b, t);
        var result = Clone(t);
        foreach (var field in mineChanged)
        {
            if (field == Attachments)
            {
                MergeAttachments(b, m, t, result);
                continue;
            }
            if (theirsChanged.Contains(field) && !mineNewer) continue;
            Copy(m, result, field);
            if (field == "status") foreach (var stamp in StatusStamps) Copy(m, result, stamp);
        }
        if (mineNewer) Copy(m, result, "updatedAt");
        return result;
    }

    // Anhänge einzeln: hängen beide Seiten etwas an, bleibt beides (wie mergeAttachments() in public/js/storage.js)
    private static void MergeAttachments(JsonObject? b, JsonObject m, JsonObject t, JsonObject result)
    {
        var before = Files(b);
        var mine = Files(m);
        var theirs = Files(t);
        var merged = new JsonArray();
        foreach (var (file, item) in theirs) if (mine.ContainsKey(file) || !before.ContainsKey(file)) merged.Add(item.DeepClone());
        foreach (var (file, item) in mine) if (!theirs.ContainsKey(file) && !before.ContainsKey(file)) merged.Add(item.DeepClone());
        if (merged.Count > 0) result[Attachments] = merged;
        else result.Remove(Attachments);
    }

    private static OrderedDictionary<string, JsonObject> Files(JsonObject? task)
    {
        var result = new OrderedDictionary<string, JsonObject>();
        foreach (var node in task?[Attachments] as JsonArray ?? []) if (node is JsonObject o) result.TryAdd(Text(o, "file"), o);
        return result;
    }

    private static HashSet<string> ChangedFields(JsonObject before, JsonObject after) =>
        before.Select(p => p.Key).Union(after.Select(p => p.Key))
            .Where(f => !StampFields.Contains(f) && !JsonNode.DeepEquals(before[f] ?? JsonValue.Create(""), after[f] ?? JsonValue.Create("")))
            .ToHashSet();

    private static void Copy(JsonObject from, JsonObject to, string field)
    {
        if (from.ContainsKey(field)) to[field] = from[field]?.DeepClone();
        else to.Remove(field);
    }

    private static JsonObject Clone(JsonObject task) => (JsonObject)task.DeepClone();

    private static string Text(JsonObject task, string field) =>
        task[field] is JsonValue v && v.TryGetValue<string>(out var s) ? s : "";

    // die Reihenfolge der Aufgaben bleibt erhalten
    private static OrderedDictionary<string, JsonObject> ById(JsonArray tasks)
    {
        var result = new OrderedDictionary<string, JsonObject>();
        foreach (var node in tasks) if (node is JsonObject o) result.TryAdd(Text(o, "id"), o);
        return result;
    }
}
