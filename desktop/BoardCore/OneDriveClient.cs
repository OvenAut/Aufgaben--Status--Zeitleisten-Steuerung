using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;

namespace ProjektStatusBoard.Core;

/// <summary>Datei oder Ordner in OneDrive</summary>
/// <param name="CTag">ändert sich nur mit dem Inhalt, der ETag auch mit Angaben über die Datei</param>
public sealed record CloudItem(string Id, string Name, string ETag, string CTag, bool IsFolder);

/// <summary>Die Datei wurde seit dem Lesen von jemand anderem geändert (oder gerade erst angelegt).</summary>
public sealed class CloudConflictException() : Exception("Die Datei wurde in OneDrive inzwischen geändert");

/// <summary>Anmeldung fehlt oder ist abgelaufen – der Benutzer muss sich neu anmelden.</summary>
public sealed class CloudSignInException(string message) : Exception(message);

/// <summary>
/// Zugriff auf den App-Ordner in OneDrive (Apps/&lt;Name der App-Registrierung&gt;) über Microsoft Graph.
/// Die Berechtigung Files.ReadWrite.AppFolder erlaubt nur diesen einen Ordner.
/// </summary>
public sealed class OneDriveClient(HttpClient http, Func<CancellationToken, Task<string>> accessToken, string baseUrl = "https://graph.microsoft.com/v1.0")
{
    private const string AppRoot = "/me/drive/special/approot";
    private const int ChunkSize = 8 * 320 * 1024; // Microsoft verlangt Vielfache von 320 KiB

    /// <param name="folderId">null = App-Ordner selbst</param>
    public async Task<List<CloudItem>> ListAsync(string? folderId, CancellationToken ct)
    {
        var result = new List<CloudItem>();
        var url = $"{baseUrl}{(folderId is null ? AppRoot : ItemPath(folderId))}/children?$select=id,name,eTag,cTag,folder&$top=200";
        while (url is not null)
        {
            using var response = await SendAsync(new HttpRequestMessage(HttpMethod.Get, url), ct);
            var page = await ReadJsonAsync(response, ct);
            foreach (var node in page["value"] as JsonArray ?? []) if (node is JsonObject item) result.Add(ToItem(item));
            url = (string?)page["@odata.nextLink"];
        }
        return result;
    }

    public async Task<byte[]> DownloadAsync(string id, CancellationToken ct)
    {
        using var response = await SendAsync(new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}{ItemPath(id)}/content"), ct);
        return await response.Content.ReadAsByteArrayAsync(ct);
    }

    /// <summary>Datei oder Ordner im App-Ordner suchen; null, wenn es sie nicht gibt.</summary>
    /// <param name="path">z. B. Projekt/anhaenge/Plan.pdf</param>
    public async Task<CloudItem?> FindAsync(string path, CancellationToken ct)
    {
        try
        {
            return await SendForItemAsync(new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}{AppRoot}:/{EscapePath(path)}?$select=id,name,eTag,cTag,folder"), ct);
        }
        catch (HttpRequestException ex) when (ex.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }
    }

    /// <summary>Große Datei laden, ohne sie ganz im Speicher zu halten.</summary>
    public async Task DownloadAsync(string id, Action<Stream> write, CancellationToken ct)
    {
        using var response = await SendAsync(new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}{ItemPath(id)}/content"), ct, HttpCompletionOption.ResponseHeadersRead);
        await using var content = await response.Content.ReadAsStreamAsync(ct);
        await Task.Run(() => write(content), ct);
    }

    /// <summary>Neue Datei hochladen, größere in Teilen. Schlägt fehl, wenn es sie schon gibt.</summary>
    public async Task<CloudItem> UploadAsync(string folder, string name, Stream content, CancellationToken ct)
    {
        var total = content.Length;
        var buffer = new byte[Math.Min(total, ChunkSize)];
        if (total <= ChunkSize)
        {
            await content.ReadExactlyAsync(buffer, ct);
            return await CreateAsync(folder, name, buffer, ct);
        }
        using var response = await SendAsync(new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}{AppRoot}:/{EscapePath(folder)}/{Uri.EscapeDataString(name)}:/createUploadSession")
        {
            Content = Json(new JsonObject { ["item"] = new JsonObject { ["@microsoft.graph.conflictBehavior"] = "fail" } })
        }, ct);
        var uploadUrl = (string)(await ReadJsonAsync(response, ct))["uploadUrl"]!;
        for (long start = 0; ;)
        {
            var count = (int)Math.Min(ChunkSize, total - start);
            await content.ReadExactlyAsync(buffer.AsMemory(0, count), ct);
            var body = Body(buffer[..count]);
            body.Headers.ContentRange = new ContentRangeHeaderValue(start, start + count - 1, total);
            // die Adresse ist selbst der Schlüssel – das Zugangstoken gehört hier nicht dazu
            using var part = await SendAsync(new HttpRequestMessage(HttpMethod.Put, uploadUrl) { Content = body }, ct, authorize: false);
            start += count;
            if (start == total) return ToItem(await ReadJsonAsync(part, ct));
        }
    }

    /// <summary>Vorhandene Datei ersetzen – nur, wenn sie noch den Stand eTag hat.</summary>
    public Task<CloudItem> ReplaceAsync(CloudItem file, byte[] content, CancellationToken ct)
    {
        var request = new HttpRequestMessage(HttpMethod.Put, $"{baseUrl}{ItemPath(file.Id)}/content") { Content = Body(content) };
        request.Headers.TryAddWithoutValidation("If-Match", file.ETag);
        return SendForItemAsync(request, ct);
    }

    /// <summary>Neue Datei anlegen (samt Projektordner) – schlägt fehl, wenn es sie schon gibt.</summary>
    public Task<CloudItem> CreateAsync(string folder, string name, byte[] content, CancellationToken ct) =>
        SendForItemAsync(new HttpRequestMessage(HttpMethod.Put,
            $"{baseUrl}{AppRoot}:/{EscapePath(folder)}/{Uri.EscapeDataString(name)}:/content?@microsoft.graph.conflictBehavior=fail")
        { Content = Body(content) }, ct);

    public Task<CloudItem> CreateFolderAsync(string name, CancellationToken ct) =>
        SendForItemAsync(new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}{AppRoot}/children")
        {
            Content = Json(new JsonObject { ["name"] = name, ["folder"] = new JsonObject(), ["@microsoft.graph.conflictBehavior"] = "fail" })
        }, ct);

    public Task<CloudItem> MoveAsync(CloudItem item, string targetFolderId, string newName, CancellationToken ct) =>
        SendForItemAsync(new HttpRequestMessage(HttpMethod.Patch, $"{baseUrl}{ItemPath(item.Id)}")
        {
            Content = Json(new JsonObject { ["parentReference"] = new JsonObject { ["id"] = targetFolderId }, ["name"] = newName })
        }, ct);

    private static string EscapePath(string path) => string.Join('/', path.Split('/').Select(Uri.EscapeDataString));

    private static string ItemPath(string id) => $"/me/drive/items/{Uri.EscapeDataString(id)}";

    private static ByteArrayContent Body(byte[] content)
    {
        var body = new ByteArrayContent(content);
        body.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        return body;
    }

    private static StringContent Json(JsonObject value) => new(value.ToJsonString(), Encoding.UTF8, "application/json");

    private static CloudItem ToItem(JsonObject item) =>
        new((string)item["id"]!, (string)item["name"]!, (string?)item["eTag"] ?? "", (string?)item["cTag"] ?? "", item["folder"] is JsonObject);

    private static async Task<JsonObject> ReadJsonAsync(HttpResponseMessage response, CancellationToken ct) =>
        JsonNode.Parse(await response.Content.ReadAsByteArrayAsync(ct)) as JsonObject ?? [];

    private async Task<CloudItem> SendForItemAsync(HttpRequestMessage request, CancellationToken ct)
    {
        using var response = await SendAsync(request, ct);
        return ToItem(await ReadJsonAsync(response, ct));
    }

    private async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct,
        HttpCompletionOption completion = HttpCompletionOption.ResponseContentRead, bool authorize = true)
    {
        using (request)
        {
            if (authorize) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await accessToken(ct));
            var response = await http.SendAsync(request, completion, ct);
            if (response.IsSuccessStatusCode) return response;
            using (response)
            {
                if (response.StatusCode is HttpStatusCode.PreconditionFailed or HttpStatusCode.Conflict) throw new CloudConflictException();
                if (response.StatusCode == HttpStatusCode.Unauthorized) throw new CloudSignInException("Die Anmeldung bei OneDrive ist abgelaufen");
                string? detail = null;
                try { detail = (string?)(await ReadJsonAsync(response, ct))["error"]?["message"]; } catch (Exception ex) when (ex is System.Text.Json.JsonException or InvalidOperationException) { }
                throw new HttpRequestException($"OneDrive meldet Fehler {(int)response.StatusCode}{(string.IsNullOrEmpty(detail) ? "" : $": {detail}")}", null, response.StatusCode);
            }
        }
    }
}
