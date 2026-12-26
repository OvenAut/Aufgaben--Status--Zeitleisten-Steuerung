using System.Net;
using ProjektStatusBoard.Core;

// Test-Host: liefert public/ von der Festplatte und beantwortet /api/... mit derselben BoardApi wie die WPF-App.
string? Arg(string name)
{
    var i = Array.IndexOf(args, name);
    return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
}

// für tools/publish-update.mjs
if (Arg("--update-key") is { } keyProps)
{
    Console.WriteLine(UpdateSigning.PublicKey(keyProps));
    return;
}
if (Arg("--sign-update") is { } signProps)
{
    Console.WriteLine(UpdateSigning.Sign(signProps, File.ReadAllBytes(Arg("--file")!)));
    return;
}

var port = int.Parse(Arg("--port") ?? "3400");
var publicDir = Path.GetFullPath(Arg("--public") ?? Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "public"));
var store = new BoardStore(BoardStore.ResolveDataDir(Directory.GetCurrentDirectory(), Arg("--data")));
// --cloud <Adresse>: Abgleich gegen einen nachgebauten Graph-/Anmeldedienst (tests/sync.test.mjs)
CloudService? cloud = null;
// --update-test <Schlüssel>: Updates statt mit dem echten mit einem Testschlüssel prüfen; "installiert" wird nur in eine Datei daneben
UpdateService? updates = null;
void UseUpdates(IUpdateSource source)
{
    if (Arg("--update-test") is not { } key) return;
    var dir = store.DataDir + "_update";
    updates = new UpdateService(cloud is null ? "desktop" : "android", source, dir, file => File.Copy(file, store.DataDir + "_installiert", overwrite: true), key);
}
if (Arg("--cloud") is { } cloudUrl)
{
    store = new BoardStore(store.DataDir) { DemoData = false };
    var stateDir = store.DataDir + "_abgleich";
    var http = new HttpClient();
    var account = new CloudAccount(http, new MemorySecrets(), "test-app://auth", cloudUrl + "/oauth");
    var client = new OneDriveClient(http, account.GetAccessTokenAsync, cloudUrl + "/v1.0");
    var sync = new CloudSync(store, client, Path.Combine(stateDir, "projekte"));
    cloud = new CloudService(sync, account, url => File.WriteAllText(Path.Combine(Directory.CreateDirectory(stateDir).FullName, "browser.txt"), url), Path.Combine(stateDir, "zuletzt.txt"));
    UseUpdates(new CloudUpdateSource(client, () => account.SignedIn));
}
else UseUpdates(new FolderUpdateSource(store.DataDir));
var api = new BoardApi(store, cloud, updates);

using var listener = new HttpListener();
listener.Prefixes.Add($"http://127.0.0.1:{port}/");
listener.Start();
Console.WriteLine($"DevHost {BoardApi.AppVersion}: http://127.0.0.1:{port}/  Daten: {store.DataDir}  Web: {publicDir}");

while (true)
{
    var ctx = await listener.GetContextAsync();
    _ = Task.Run(async () =>
    {
        var req = ctx.Request;
        var res = ctx.Response;
        try
        {
            var path = req.Url!.AbsolutePath;
            if (path == "/test/callback" && cloud is not null)
            {
                await cloud.CompleteSignInAsync("test-app://auth" + req.Url.Query);
                await Send(res, 200, "application/json", "{}"u8.ToArray(), "no-store");
                return;
            }
            if (path == "/test/sync" && cloud is not null)
            {
                await cloud.RunAsync();
                await Send(res, 200, "application/json", System.Text.Encoding.UTF8.GetBytes(cloud.Status().ToJsonString()), "no-store");
                return;
            }
            if (path.StartsWith("/api/", StringComparison.Ordinal))
            {
                using var ms = new MemoryStream();
                await req.InputStream.CopyToAsync(ms);
                var r = api.Handle(req.HttpMethod, req.Url.AbsolutePath, req.Url.Query, ms.ToArray());
                await Send(res, r.Status, r.ContentType, r.Body, "no-store");
                return;
            }
            var rel = BoardApi.StaticPath(path);
            var file = rel is null ? null : Path.Combine(publicDir, rel);
            if (file is null || !File.Exists(file))
            {
                await Send(res, 404, "text/plain; charset=utf-8", "Nicht gefunden"u8.ToArray(), "no-cache");
                return;
            }
            await Send(res, 200, BoardApi.MimeType(file), await File.ReadAllBytesAsync(file), "no-cache");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex);
            try { res.StatusCode = 500; res.Close(); } catch { }
        }
    });
}

static async Task Send(HttpListenerResponse res, int status, string contentType, byte[] body, string cache)
{
    res.StatusCode = status;
    res.ContentType = contentType;
    res.Headers["Cache-Control"] = cache;
    res.ContentLength64 = body.Length;
    await res.OutputStream.WriteAsync(body);
    res.Close();
}

file sealed class MemorySecrets : ISecretStore
{
    private readonly Dictionary<string, string> _values = [];
    public string? Load(string key) { lock (_values) return _values.GetValueOrDefault(key); }
    public void Save(string key, string? value) { lock (_values) { if (value is null) _values.Remove(key); else _values[key] = value; } }
}
