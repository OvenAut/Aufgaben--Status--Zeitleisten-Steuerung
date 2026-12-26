using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace ProjektStatusBoard.Core;

/// <summary>Die Datei lässt sich nicht anhängen (leer oder zu groß).</summary>
public sealed class AttachmentException(string message) : Exception(message);

/// <summary>
/// Dateianhänge: daten/&lt;Projekt&gt;/anhaenge/&lt;Name&gt;_&lt;Kennung&gt;.&lt;Endung&gt;.
/// Die Aufgabe nennt ihre Dateien im Feld "attachments" ([{ file, name, size, addedAt }]).
/// Entfernt man einen Anhang, bleibt die Datei liegen: Rückgängig und Sicherungen brauchen sie noch.
/// Endgültig gelöscht wird nur über DeleteUnusedAttachments ("Sicherungen &amp; Papierkorb").
/// </summary>
public sealed partial class BoardStore
{
    public const string AttachmentDirName = "anhaenge";
    public const int MaxAttachment = 100 * 1024 * 1024;

    // so lange kann eine Datei schon da sein, bevor die Aufgabe dazu gespeichert oder abgeglichen ist
    private static readonly TimeSpan UnusedAfter = TimeSpan.FromDays(1);

    /// <summary>Pfad der Datei (vorhanden oder nicht); null bei unzulässigem Namen.</summary>
    public string? AttachmentPath(string project, string file) =>
        file.Length is 0 or > 200 || file[0] == '.' || file.Any(c => c < 0x20 || "<>:\"/\\|?*".Contains(c))
            ? null
            : Path.Combine(ProjectDir(project), AttachmentDirName, file);

    /// <summary>Neue Datei ablegen; liefert den Eintrag für das Feld "attachments".</summary>
    public JsonObject AddAttachment(string project, string name, Stream content)
    {
        name = name[(name.LastIndexOfAny(['/', '\\']) + 1)..].Trim();
        if (name.Length == 0) name = "Datei";
        var file = StoredName(name);
        var size = WriteAttachment(project, file, content, MaxAttachment);
        return new JsonObject { ["file"] = file, ["name"] = name, ["size"] = size, ["addedAt"] = NowIso() };
    }

    // lesbar und trotzdem eindeutig: "Plan.pdf" → "Plan_3fa91c07.pdf"
    private static string StoredName(string name)
    {
        var clean = new StringBuilder();
        foreach (var c in name) clean.Append(c < 0x20 || "<>:\"/\\|?*".Contains(c) ? '_' : c);
        var safe = clean.ToString();
        var ext = Path.GetExtension(safe).TrimEnd(' ', '.');
        if (ext.Length > 12) ext = "";
        var stem = safe[..(safe.Length - ext.Length)].Trim(' ', '.', '~');
        if (stem.Length > 80) stem = stem[..(char.IsHighSurrogate(stem[79]) ? 79 : 80)].TrimEnd(' ', '.');
        if (stem.Length == 0) stem = "Datei";
        return $"{stem}_{Convert.ToHexString(RandomNumberGenerator.GetBytes(4)).ToLowerInvariant()}{ext}";
    }

    internal long WriteAttachment(string project, string file, Stream content, long limit)
    {
        var target = AttachmentPath(project, file) ?? throw new AttachmentException("Unzulässiger Dateiname");
        var dir = Path.GetDirectoryName(target)!;
        Directory.CreateDirectory(dir);
        var tmp = Path.Combine(dir, $".{Guid.NewGuid():N}.tmp");
        try
        {
            long size = 0;
            using (var stream = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                var buffer = new byte[128 * 1024];
                for (int read; (read = content.Read(buffer)) > 0;)
                {
                    size += read;
                    if (size > limit) throw new AttachmentException($"Die Datei ist zu groß (höchstens {MaxAttachment / 1024 / 1024} MB)");
                    stream.Write(buffer, 0, read);
                }
                stream.Flush(flushToDisk: true);
            }
            if (size == 0) throw new AttachmentException("Die Datei ist leer");
            WithRetry(() => { File.Move(tmp, target, overwrite: true); return true; });
            return size;
        }
        catch
        {
            try { File.Delete(tmp); } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
            throw;
        }
    }

    public List<FileInfo> ListAttachments(string project)
    {
        var dir = new DirectoryInfo(Path.Combine(ProjectDir(project), AttachmentDirName));
        return dir.Exists ? [.. dir.GetFiles().Where(f => f.Name[0] != '.')] : [];
    }

    /// <summary>Dateien, die eine Aufgabe des gespeicherten Standes nennt.</summary>
    internal HashSet<string> UsedAttachments(string project)
    {
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var task in ReadSnapshot(project)?.Tasks ?? [])
        {
            if (task?["attachments"] is not JsonArray list) continue;
            foreach (var item in list) if (item is JsonObject o && StringOf(o, "file") is { } file) used.Add(file);
        }
        return used;
    }

    /// <summary>Zurückziehen, solange keine Aufgabe die Datei nennt (Formular abgebrochen).</summary>
    public bool DeleteAttachmentIfUnused(string project, string file)
    {
        lock (_lock)
        {
            if (AttachmentPath(project, file) is not { } path || !File.Exists(path) || UsedAttachments(project).Contains(file)) return false;
            WithRetry(() => { File.Delete(path); return true; });
            return true;
        }
    }

    public List<FileInfo> UnusedAttachments(string project)
    {
        var files = ListAttachments(project);
        if (files.Count == 0) return files;
        var used = UsedAttachments(project);
        var limit = _clock().ToUniversalTime() - UnusedAfter;
        // CreationTime: beim Übertragen durch OneDrive behält die Datei das alte Änderungsdatum
        return [.. files.Where(f => !used.Contains(f.Name) && f.LastWriteTimeUtc < limit && f.CreationTimeUtc < limit)];
    }

    public int DeleteUnusedAttachments(string project)
    {
        lock (_lock)
        {
            var files = UnusedAttachments(project);
            foreach (var file in files) WithRetry(() => { File.Delete(file.FullName); return true; });
            return files.Count;
        }
    }
}
