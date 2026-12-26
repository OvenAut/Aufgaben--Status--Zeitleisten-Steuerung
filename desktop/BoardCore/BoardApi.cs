using System.Reflection;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ProjektStatusBoard.Core;

public sealed record ApiResponse(int Status, string ContentType, byte[] Body)
{
    public string ReasonPhrase => Status switch
    {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        503 => "Service Unavailable",
        _ => "Internal Server Error"
    };
}

/// <summary>
/// Die Schnittstelle /api/... der Web-Oberfläche.
/// Unabhängig vom Transport: die WPF-App ruft sie aus WebView2 heraus auf, der Test-Host über HTTP.
/// </summary>
/// <param name="cloud">Abgleich mit OneDrive; null = nicht vorhanden (PC: das erledigt der OneDrive-Client von Windows)</param>
/// <param name="updates">neue Versionen des Programms; null = nicht vorhanden</param>
public sealed class BoardApi(BoardStore store, CloudService? cloud = null, UpdateService? updates = null)
{
    public const string AppName = "Projekt-Status-Board";
    public const int MaxBody = 20 * 1024 * 1024;

    public static string AppVersion =>
        typeof(BoardApi).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "1.0.0";

    private static readonly JsonSerializerOptions ResponseJson = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    public BoardStore Store => store;

    /// <param name="path">z. B. /api/projects/Hauptprojekt/tasks (noch URL-kodiert)</param>
    /// <param name="query">Query-String ohne "?" (darf leer sein)</param>
    public ApiResponse Handle(string method, string path, string? query, byte[]? body)
    {
        try
        {
            var response = Route(method.ToUpperInvariant(), path, ParseQuery(query), body ?? []);
            if (response.Status == 200 && !method.Equals("GET", StringComparison.OrdinalIgnoreCase) && !path.StartsWith("/api/sync", StringComparison.Ordinal) && !path.StartsWith("/api/update", StringComparison.Ordinal)) cloud?.Schedule();
            return response;
        }
        catch (BoardConflictException ex)
        {
            return Json(409, new JsonObject
            {
                ["error"] = ex.Message,
                ["code"] = "conflict",
                ["revision"] = ex.Current?.Revision ?? "",
                ["tasks"] = ex.Current?.Tasks ?? []
            });
        }
        catch (BoardDataException ex)
        {
            return Json(503, new JsonObject { ["error"] = ex.Message, ["code"] = ex.Damaged ? "damaged" : "locked" });
        }
        catch (AttachmentException ex)
        {
            return Json(400, new JsonObject { ["error"] = ex.Message });
        }
        catch (Exception ex)
        {
            return Json(500, new JsonObject { ["error"] = ex.Message });
        }
    }

    private ApiResponse Route(string method, string path, Dictionary<string, string> query, byte[] body)
    {
        var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries).Select(Uri.UnescapeDataString).ToArray(); // ["api", ...]
        if (parts.Length < 2 || parts[0] != "api") return NotFound();

        if (parts[1] == "health")
        {
            return Json(200, new JsonObject { ["ok"] = true, ["app"] = AppName, ["version"] = AppVersion, ["dataDir"] = store.DataDir });
        }
        if (parts[1] == "trash")
        {
            if (parts.Length == 2 && method == "GET") return Json(200, store.ListTrash());
            if (parts.Length == 3 && parts[2] == "restore" && method == "POST")
            {
                var name = ParseObject(body)?["id"] is JsonValue v && v.TryGetValue<string>(out var id) ? store.RestoreProject(id) : null;
                return name is null
                    ? Json(404, new JsonObject { ["error"] = "Nicht im Papierkorb gefunden" })
                    : Json(200, new JsonObject { ["ok"] = true, ["name"] = name });
            }
            return NotFound();
        }
        if (parts[1] == "sync") return Sync(parts, method, body);
        if (parts[1] == "update") return Update(parts, method);
        if (parts[1] == "overview") return parts.Length == 2 && method == "GET" ? Json(200, store.Overview()) : NotFound();
        if (parts[1] != "projects") return NotFound();

        if (parts.Length == 2 && method == "GET") return Json(200, store.ListProjects());

        if (parts.Length == 3 && method == "DELETE")
        {
            var target = store.DeleteProject(parts[2]);
            return target is null
                ? Json(404, new JsonObject { ["error"] = "Projekt nicht gefunden" })
                : Json(200, new JsonObject { ["ok"] = true, ["trash"] = Path.GetRelativePath(store.DataDir, target) });
        }

        if (parts.Length < 4) return NotFound();
        var project = parts[2];
        if (BoardStore.IsReserved(project)) return Json(400, new JsonObject { ["error"] = "Dieser Projektname ist reserviert" });
        if (parts[3] == "attachments") return Attachments(project, parts[4..], method, query, body);
        if (parts.Length != 4) return NotFound();

        switch (parts[3], method)
        {
            case ("tasks", "GET"):
            {
                store.MergeConflictCopies(project);
                var snapshot = store.ReadSnapshot(project);
                return Json(200, new JsonObject
                {
                    ["project"] = project,
                    ["exists"] = snapshot is not null,
                    ["firstStart"] = snapshot is null && store.IsFirstStart(),
                    ["revision"] = snapshot?.Revision ?? "",
                    ["tasks"] = snapshot?.Tasks ?? []
                });
            }
            case ("tasks", "PUT"):
            {
                if (body.Length > MaxBody) return Json(413, new JsonObject { ["error"] = "Anfrage zu groß" });
                JsonNode? parsed;
                try
                {
                    parsed = JsonNode.Parse(body);
                }
                catch (JsonException)
                {
                    return Json(400, new JsonObject { ["error"] = "Ungültiges JSON" });
                }
                if (parsed is not JsonArray tasks || !IsTaskList(tasks))
                {
                    return Json(400, new JsonObject { ["error"] = "Erwartet wird eine Liste von Aufgaben mit \"id\"" });
                }
                query.TryGetValue("reason", out var reason);
                query.TryGetValue("rev", out var baseRevision);
                return Saved(store.SaveTasks(project, tasks, reason, baseRevision));
            }
            case ("backups", "GET"):
                return Json(200, store.ListBackups(project));
            case ("restore", "POST"):
            {
                // { "name": "tasks_….json" } = Sicherung, { "tasks": [...] } = Stand aus dem Zwischenspeicher der Oberfläche
                var request = ParseObject(body);
                if (request?["tasks"] is JsonArray list && IsTaskList(list))
                {
                    return Saved(store.ReplaceTasks(project, (JsonArray)list.DeepClone()));
                }
                var restored = request?["name"] is JsonValue v && v.TryGetValue<string>(out var name) ? store.RestoreBackup(project, name) : null;
                return restored is { } r ? Saved(r) : Json(404, new JsonObject { ["error"] = "Sicherung nicht gefunden" });
            }
            case ("history", "GET"):
                query.TryGetValue("from", out var from);
                query.TryGetValue("to", out var to);
                return Json(200, store.ReadHistory(project, from, to));
        }
        return NotFound();
    }

    /// <param name="rest">[] = alle, [Datei], [Datei, "load"] = nötigenfalls aus OneDrive holen</param>
    private ApiResponse Attachments(string project, string[] rest, string method, Dictionary<string, string> query, byte[] body)
    {
        if (rest.Length == 0)
        {
            switch (method)
            {
                case "GET":
                    var unused = store.UnusedAttachments(project);
                    return Json(200, new JsonObject
                    {
                        ["files"] = new JsonArray([.. store.ListAttachments(project).Select(f => (JsonNode?)f.Name)]),
                        ["unused"] = unused.Count,
                        ["unusedSize"] = unused.Sum(f => f.Length)
                    });
                case "POST":
                    return Json(200, store.AddAttachment(project, query.GetValueOrDefault("name", ""), new MemoryStream(body)));
                case "DELETE":
                    return Json(200, new JsonObject { ["deleted"] = store.DeleteUnusedAttachments(project) });
            }
            return NotFound();
        }
        if (store.AttachmentPath(project, rest[0]) is not { } path) return NotFound();
        if (rest.Length == 2 && rest[1] == "load" && method == "GET")
        {
            var error = File.Exists(path) ? null
                : cloud is null ? "Die Datei ist noch nicht da. Vielleicht überträgt OneDrive sie gerade."
                : cloud.FetchAttachmentAsync(project, rest[0]).GetAwaiter().GetResult();
            return error is null ? Json(200, new JsonObject { ["ok"] = true }) : Json(404, new JsonObject { ["error"] = error });
        }
        if (rest.Length != 1) return NotFound();
        if (method == "DELETE") return Json(200, new JsonObject { ["ok"] = store.DeleteAttachmentIfUnused(project, rest[0]) });
        if (method != "GET") return NotFound();
        if (!File.Exists(path)) return Json(404, new JsonObject { ["error"] = "Datei nicht vorhanden" });
        // nur Bilder mit ihrem Typ: alles andere soll die Oberfläche nie selbst darstellen
        var type = MimeType(path);
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var content = new MemoryStream();
        file.CopyTo(content);
        return new(200, type.StartsWith("image/", StringComparison.Ordinal) ? type : "application/octet-stream", content.ToArray());
    }

    private ApiResponse Update(string[] parts, string method)
    {
        if (updates is null) return parts.Length == 2 && method == "GET" ? Json(200, new JsonObject { ["available"] = false }) : NotFound();
        switch (parts.Length == 3 ? parts[2] : "", method)
        {
            case ("", "GET"):
                return Json(200, updates.Status());
            case ("check", "POST"):
                _ = updates.CheckAsync(report: true); // Ergebnis über GET, sobald state nicht mehr "checking" ist
                return Json(200, updates.Status());
            case ("install", "POST"):
                _ = updates.InstallAsync();
                return Json(200, updates.Status());
        }
        return NotFound();
    }

    private ApiResponse Sync(string[] parts, string method, byte[] body)
    {
        if (cloud is null) return parts.Length == 2 && method == "GET" ? Json(200, new JsonObject { ["available"] = false }) : NotFound();
        switch (parts.Length == 3 ? parts[2] : "", method)
        {
            case ("", "GET"):
                return Json(200, cloud.Status());
            case ("run", "POST"):
                _ = cloud.RunAsync();
                return Json(200, cloud.Status());
            case ("signin", "POST"):
                try
                {
                    cloud.SignIn(ParseObject(body)?["clientId"] is JsonValue v && v.TryGetValue<string>(out var id) ? id : "");
                }
                catch (ArgumentException ex)
                {
                    return Json(400, new JsonObject { ["error"] = ex.Message });
                }
                return Json(200, cloud.Status());
            case ("signout", "POST"):
                cloud.SignOut();
                return Json(200, cloud.Status());
        }
        return NotFound();
    }

    private static bool IsTaskList(JsonArray tasks) => tasks.All(t => t is JsonObject o && o["id"] is not null);

    private static JsonObject? ParseObject(byte[] body)
    {
        try { return JsonNode.Parse(body) as JsonObject; }
        catch (JsonException) { return null; }
    }

    private static ApiResponse Saved((JsonArray Tasks, int Logged, string Revision) result) =>
        Json(200, new JsonObject { ["tasks"] = result.Tasks.DeepClone(), ["logged"] = result.Logged, ["revision"] = result.Revision });

    private static ApiResponse NotFound() => Json(404, new JsonObject { ["error"] = "Unbekannte API-Adresse" });

    private static ApiResponse Json(int status, JsonNode node) =>
        new(status, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(node.ToJsonString(ResponseJson)));

    internal static Dictionary<string, string> ParseQuery(string? query)
    {
        var result = new Dictionary<string, string>();
        if (string.IsNullOrEmpty(query)) return result;
        foreach (var pair in query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var i = pair.IndexOf('=');
            var key = Uri.UnescapeDataString((i < 0 ? pair : pair[..i]).Replace('+', ' '));
            var value = i < 0 ? "" : Uri.UnescapeDataString(pair[(i + 1)..].Replace('+', ' '));
            result[key] = value;
        }
        return result;
    }

    // ------------------------------------------------------------------
    // statische Dateien der Web-Oberfläche
    // ------------------------------------------------------------------

    public const string StartPage = "projekt_status_aufgaben_board.html";

    public static string MimeType(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".html" => "text/html; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".js" => "text/javascript; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".bmp" => "image/bmp",
        ".avif" => "image/avif",
        ".ico" => "image/x-icon",
        ".woff2" => "font/woff2",
        ".txt" or "" => "text/plain; charset=utf-8",
        ".md" => "text/markdown; charset=utf-8",
        _ => "application/octet-stream"
    };

    /// <summary>URL-Pfad → relativer Dateipfad in public/ ("/" → Startseite); null bei unzulässigem Pfad.</summary>
    public static string? StaticPath(string urlPath)
    {
        var rel = Uri.UnescapeDataString(urlPath).TrimStart('/');
        if (rel.Length == 0) rel = StartPage;
        if (rel.Split('/').Any(seg => seg is ".." or ".") || rel.Contains('\\')) return null;
        return rel;
    }
}
