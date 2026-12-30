using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using Android.Content;
using Android.Content.PM;
using Android.Content.Res;
using Android.Graphics;
using Android.OS;
using Android.Provider;
using Android.Views;
using Android.Webkit;
using Android.Window;
using AT.Projektstatusboard;
using ProjektStatusBoard.Core;

namespace ProjektStatusBoard.Mobile;

/// <summary>
/// Einziges Fenster: eine WebView mit der Oberfläche aus public/ unter https://board.example/.
/// Die Adresse gibt es im Netz nicht – Dateien kommen aus der APK, /api/... beantwortet BoardCore (siehe Assets/bridge.js).
/// </summary>
[Activity(MainLauncher = true, Exported = true, LaunchMode = LaunchMode.SingleTask, WindowSoftInputMode = SoftInput.AdjustResize,
    ConfigurationChanges = ConfigChanges.Orientation | ConfigChanges.ScreenSize | ConfigChanges.ScreenLayout | ConfigChanges.SmallestScreenSize |
                           ConfigChanges.UiMode | ConfigChanges.Keyboard | ConfigChanges.KeyboardHidden | ConfigChanges.Density | ConfigChanges.FontScale)]
// Rückkehr von der Microsoft-Anmeldung im Browser
[IntentFilter([Intent.ActionView], Categories = [Intent.CategoryDefault, Intent.CategoryBrowsable], DataScheme = "projektstatusboard", DataHost = "auth")]
public class MainActivity : Activity
{
    private const string Host = "board.example"; // reserviert (RFC 2606), wird nie ins Internet aufgelöst
    private const string Origin = "https://" + Host + "/";
    private const int PickFileRequest = 1;
    private const int PickAttachmentRequest = 2;
    private const int CameraRequest = 3;

    private static readonly JsonSerializerOptions Relaxed = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private WebView _web = null!;
    private View _root = null!;
    private IValueCallback? _fileCallback;
    private (string? Id, string Project, string Photo)? _attach; // laufende Auswahl für einen Anhang

    protected override void OnCreate(Bundle? savedInstanceState)
    {
        base.OnCreate(savedInstanceState);
        var debuggable = (ApplicationInfo!.Flags & ApplicationInfoFlags.Debuggable) != 0;
        WebView.SetWebContentsDebuggingEnabled(debuggable);

        _web = new WebView(this);
        var settings = _web.Settings;
        settings.JavaScriptEnabled = true;
        settings.DomStorageEnabled = true;
        settings.AllowFileAccess = false;
        settings.AllowContentAccess = true; // nur für die Dateiauswahl beim Import
        ApplyFontScale(Resources!.Configuration!);
        _web.AddJavascriptInterface(new Bridge(this), "BoardAndroid");
        _web.SetWebViewClient(new Client(this));
        _web.SetWebChromeClient(new Chrome(this));

        var frame = new FrameLayout(this);
        frame.AddView(_web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MatchParent, ViewGroup.LayoutParams.MatchParent));
        // Statusleiste, Kameraausschnitt, Navigationsleiste und Tastatur freihalten
        frame.SetOnApplyWindowInsetsListener(new InsetsListener());
        _root = frame;
        SetContentView(frame);
#pragma warning disable CA1422 // ab Android 15 ist das ohnehin so
        if (OperatingSystem.IsAndroidVersionAtLeast(30)) Window!.SetDecorFitsSystemWindows(false);
        Window!.SetStatusBarColor(Color.Transparent);
        Window.SetNavigationBarColor(Color.Transparent);
#pragma warning restore CA1422
        // bis die Oberfläche ihre Farben meldet
        var night = (Resources!.Configuration!.UiMode & UiMode.NightMask) == UiMode.NightYes;
        var start = night ? Color.Rgb(18, 26, 43) : Color.White;
        SetColors(start, start, start, night, night);

        if (OperatingSystem.IsAndroidVersionAtLeast(33))
        {
            OnBackInvokedDispatcher.RegisterOnBackInvokedCallback(IOnBackInvokedDispatcher.PriorityDefault, new BackCallback(HandleBack));
        }

        Backend.Instance.Cloud.StatusChanged += OnSyncStatus;
        Backend.Instance.Updates.Found += OnUpdateFound;
        HandleSignInReturn(Intent);
        _web.LoadUrl(Origin);
    }

    // Die Schrift ist für den PC-Bildschirm bemessen, am Handy daher 25 % größer. Dazu kommt die Schriftgröße aus den
    // Android-Einstellungen, zusammen höchstens das Doppelte; die Anzeigegröße (Pixeldichte) berücksichtigt die WebView von selbst
    private void ApplyFontScale(Configuration config) => _web.Settings.TextZoom = (int)Math.Min(200, Math.Round(125 * config.FontScale));

    public override void OnConfigurationChanged(Configuration newConfig)
    {
        base.OnConfigurationChanged(newConfig);
        var before = _web.Settings.TextZoom;
        ApplyFontScale(newConfig);
        if (_web.Settings.TextZoom != before) Reply(new JsonObject { ["type"] = "font" }); // Zeilenhöhen anpassen
    }

    protected override void OnDestroy()
    {
        Backend.Instance.Cloud.StatusChanged -= OnSyncStatus;
        Backend.Instance.Updates.Found -= OnUpdateFound;
        _web.Destroy();
        base.OnDestroy();
    }

    protected override void OnResume()
    {
        base.OnResume();
        _web.OnResume();
        _ = Backend.Instance.Cloud.RunAsync();
    }

    protected override void OnPause()
    {
        // ausstehende Änderungen sofort hochladen, solange die App noch laufen darf
        _ = Backend.Instance.Cloud.RunAsync();
        base.OnPause();
    }

    protected override void OnNewIntent(Intent? intent)
    {
        base.OnNewIntent(intent);
        HandleSignInReturn(intent);
    }

    private static void HandleSignInReturn(Intent? intent)
    {
        if (intent?.DataString is not { } uri || !uri.StartsWith(Backend.RedirectUri, StringComparison.OrdinalIgnoreCase)) return;
        intent.SetData(null); // nach dem Drehen oder Neuaufbau nicht noch einmal auswerten
        _ = Backend.Instance.Cloud.CompleteSignInAsync(uri);
    }

    // ------------------------------------------------------------------
    // Zurück-Taste
    // ------------------------------------------------------------------

    private void HandleBack() =>
        _web.EvaluateJavascript("typeof __boardBack === 'function' && __boardBack()", new ValueCallback(handled =>
        {
            if (handled != "true") MoveTaskToBack(true);
        }));

#pragma warning disable CS0672, CA1422 // Android 10–12
    public override void OnBackPressed() => HandleBack();
#pragma warning restore CS0672, CA1422

    // ------------------------------------------------------------------
    // Nachrichten der Oberfläche (Assets/bridge.js) – kommen auf einem Hintergrund-Thread an
    // ------------------------------------------------------------------

    private void OnBridgeMessage(string json)
    {
        if (JsonNode.Parse(json) is not JsonObject msg) return;
        var id = (string?)msg["id"];
        switch ((string?)msg["type"])
        {
            case "api":
                Task.Run(() =>
                {
                    var body = (string?)msg["body"];
                    var r = Backend.Instance.Api.Handle((string)msg["method"]!, (string)msg["path"]!, (string?)msg["query"],
                        string.IsNullOrEmpty(body) ? null : Encoding.UTF8.GetBytes(body));
                    Reply(new JsonObject { ["id"] = id, ["status"] = r.Status, ["body"] = Encoding.UTF8.GetString(r.Body) });
                });
                break;
            case "theme":
                var dark = (bool?)msg["dark"] ?? false;
                var (header, panel, page) = (Color.ParseColor((string)msg["header"]!), Color.ParseColor((string)msg["panel"]!), Color.ParseColor((string)msg["page"]!));
                var darkHeader = (bool?)msg["darkHeader"] ?? dark;
                RunOnUiThread(() => SetColors(header, panel, page, darkHeader, dark));
                break;
            case "fullscreen":
                var full = (bool?)msg["on"] ?? false;
                RunOnUiThread(() => SetFullscreen(full));
                break;
            case "copy":
                var text = (string?)msg["text"] ?? "";
                RunOnUiThread(() => Reply(Clipboard(id, c => { c.PrimaryClip = ClipData.NewPlainText("Projekt-Board", text); return null; })));
                break;
            case "paste":
                RunOnUiThread(() => Reply(Clipboard(id, c => c.PrimaryClip is { ItemCount: > 0 } clip ? clip.GetItemAt(0)?.CoerceToText(this) : null)));
                break;
            case "attach":
                var (target, camera) = ((string)msg["project"]!, (string?)msg["source"] == "camera");
                RunOnUiThread(() => PickAttachment(id, target, camera));
                break;
            case "openAttachment":
                var (from, file) = ((string)msg["project"]!, (string)msg["file"]!);
                RunOnUiThread(() => Reply(OpenAttachment(id, from, file)));
                break;
            case "save":
                Task.Run(() => Reply(SaveToDownloads(id, (string)msg["name"]!, Convert.FromBase64String((string)msg["data"]!))));
                break;
        }
    }

    private JsonObject Clipboard(string? id, Func<ClipboardManager, string?> action)
    {
        var reply = new JsonObject { ["id"] = id };
        try
        {
            reply["text"] = action((ClipboardManager)GetSystemService(ClipboardService)!) ?? "";
        }
        catch (Exception ex)
        {
            reply["error"] = ex.Message;
        }
        return reply;
    }

    private void Reply(JsonObject message)
    {
        var script = $"window.__boardReceive && __boardReceive({message.ToJsonString(Relaxed)})";
        RunOnUiThread(() => { if (!IsDestroyed) _web.EvaluateJavascript(script, null); });
    }

    private void OnUpdateFound(string version) => Reply(new JsonObject { ["type"] = "update" });

    private void OnSyncStatus(List<string> changed) =>
        Reply(new JsonObject { ["type"] = "sync", ["changed"] = new JsonArray([.. changed.Select(c => (JsonNode?)c)]) });

    // Gantt im Querformat: auch Statusleiste und Navigationsleiste ausblenden (vom Rand wischen zeigt sie kurz)
    private void SetFullscreen(bool on)
    {
        if (!OperatingSystem.IsAndroidVersionAtLeast(30) || Window!.InsetsController is not { } bars) return;
        bars.SystemBarsBehavior = (int)WindowInsetsControllerBehavior.ShowTransientBarsBySwipe;
        _fullscreen = on;
        PaintRoot();
        if (on) bars.Hide(WindowInsets.Type.SystemBars());
        else bars.Show(WindowInsets.Type.SystemBars());
    }

    private Color _headerColor, _panelColor;
    private bool _fullscreen;

    // Hinter der Statusleiste liegt die Farbe der Kopfleiste, hinter der Navigationsleiste die der Leiste unten
    private void PaintRoot()
    {
        var top = _fullscreen ? _panelColor : _headerColor;
        var paint = new Android.Graphics.Drawables.GradientDrawable();
        paint.SetOrientation(Android.Graphics.Drawables.GradientDrawable.Orientation.TopBottom!);
        paint.SetColors([top.ToArgb(), top.ToArgb(), _panelColor.ToArgb(), _panelColor.ToArgb()], [0f, 0.12f, 0.12f, 1f]);
        _root.Background = paint;
    }

    private void SetColors(Color header, Color panel, Color page, bool darkHeader, bool dark)
    {
        (_headerColor, _panelColor) = (header, panel);
        PaintRoot();
        _web.SetBackgroundColor(page);
        if (OperatingSystem.IsAndroidVersionAtLeast(30))
        {
            const int status = (int)WindowInsetsControllerAppearance.LightStatusBars, navigation = (int)WindowInsetsControllerAppearance.LightNavigationBars;
            Window!.InsetsController?.SetSystemBarsAppearance((darkHeader ? 0 : status) | (dark ? 0 : navigation), status | navigation);
        }
    }

    // ------------------------------------------------------------------
    // Dateien
    // ------------------------------------------------------------------

    private JsonObject SaveToDownloads(string? id, string name, byte[] data)
    {
        var reply = new JsonObject { ["id"] = id };
        try
        {
            var safe = string.Join("_", name.Split(System.IO.Path.GetInvalidFileNameChars().Union(":*?\"<>|\\/").ToArray())).Trim();
            using var values = new ContentValues();
            values.Put(MediaStore.IMediaColumns.DisplayName, safe);
            values.Put(MediaStore.IMediaColumns.MimeType, BoardApi.MimeType(safe).Split(';')[0]);
            values.Put(MediaStore.IMediaColumns.RelativePath, Android.OS.Environment.DirectoryDownloads);
            var uri = ContentResolver!.Insert(MediaStore.Downloads.ExternalContentUri, values) ?? throw new IOException("Downloads nicht verfügbar");
            using (var stream = ContentResolver.OpenOutputStream(uri) ?? throw new IOException("Datei nicht beschreibbar")) stream.Write(data);
            reply["file"] = safe;
        }
        catch (Exception ex)
        {
            reply["error"] = ex.Message;
        }
        return reply;
    }

    private bool PickFile(IValueCallback callback)
    {
        _fileCallback?.OnReceiveValue(null);
        _fileCallback = callback;
        var intent = new Intent(Intent.ActionOpenDocument).AddCategory(Intent.CategoryOpenable)!.SetType("*/*");
        try
        {
            StartActivityForResult(intent, PickFileRequest);
            return true;
        }
        catch (ActivityNotFoundException)
        {
            _fileCallback = null;
            return false;
        }
    }

    protected override void OnActivityResult(int requestCode, Result resultCode, Intent? data)
    {
        base.OnActivityResult(requestCode, resultCode, data);
        if (requestCode is PickAttachmentRequest or CameraRequest)
        {
            FinishAttachment(requestCode == CameraRequest, resultCode == Result.Ok, data);
            return;
        }
        if (requestCode != PickFileRequest) return;
        // auch beim Abbrechen antworten, sonst öffnet sich die Auswahl nie wieder
        _fileCallback?.OnReceiveValue(resultCode == Result.Ok && data?.Data is { } uri ? new Android.Net.Uri[] { uri } : null);
        _fileCallback = null;
    }

    // ------------------------------------------------------------------
    // Anhänge
    // ------------------------------------------------------------------

    private void PickAttachment(string? id, string project, bool camera)
    {
        if (_attach is { } open) Reply(new JsonObject { ["id"] = open.Id }); // sollte nicht vorkommen, sonst wartete die Oberfläche ewig
        var photo = $"Foto {DateTime.Now:yyyy-MM-dd HH-mm-ss}.jpg";
        _attach = (id, project, photo);
        try
        {
            if (camera)
            {
                var uri = FileProvider.PhotoUri(photo);
                var intent = new Intent(MediaStore.ActionImageCapture).PutExtra(MediaStore.ExtraOutput, uri)!;
                intent.ClipData = ClipData.NewRawUri("", uri);
                intent.AddFlags(ActivityFlags.GrantWriteUriPermission | ActivityFlags.GrantReadUriPermission);
                StartActivityForResult(intent, CameraRequest);
            }
            else
            {
                StartActivityForResult(new Intent(Intent.ActionOpenDocument).AddCategory(Intent.CategoryOpenable)!.SetType("*/*")!
                    .PutExtra(Intent.ExtraAllowMultiple, true), PickAttachmentRequest);
            }
        }
        catch (ActivityNotFoundException)
        {
            _attach = null;
            Reply(new JsonObject { ["id"] = id, ["error"] = camera ? "Keine Kamera-App gefunden" : "Keine App zum Auswählen von Dateien gefunden" });
        }
    }

    private void FinishAttachment(bool camera, bool ok, Intent? data)
    {
        if (_attach is not { } attach) return; // App wurde zwischendurch neu gestartet
        _attach = null;
        var uris = new List<Android.Net.Uri>();
        if (ok && camera) uris.Add(FileProvider.PhotoUri(attach.Photo));
        else if (ok && data?.ClipData is { } clip) for (var i = 0; i < clip.ItemCount; i++) { if (clip.GetItemAt(i)?.Uri is { } uri) uris.Add(uri); }
        else if (ok && data?.Data is { } single) uris.Add(single);
        Task.Run(() =>
        {
            var files = new JsonArray();
            var errors = new List<string>();
            foreach (var uri in uris)
            {
                var name = camera ? attach.Photo : DisplayName(uri);
                try
                {
                    using var stream = ContentResolver!.OpenInputStream(uri) ?? throw new IOException("nicht lesbar");
                    files.Add(Backend.Instance.Api.Store.AddAttachment(attach.Project, name, stream));
                }
                catch (Exception ex)
                {
                    errors.Add($"„{name}“: {ex.Message}");
                }
            }
            if (camera) FileProvider.DeletePhotos();
            Reply(new JsonObject { ["id"] = attach.Id, ["files"] = files, ["error"] = errors.Count > 0 ? string.Join("\n", errors) : null });
        });
    }

    private string DisplayName(Android.Net.Uri uri)
    {
        try
        {
            using var cursor = ContentResolver!.Query(uri, [IOpenableColumns.DisplayName], null, null, null);
            if (cursor?.MoveToFirst() == true && cursor.GetString(0) is { Length: > 0 } name) return name;
        }
        catch (Exception)
        {
            // Anbieter ohne Namen
        }
        return uri.LastPathSegment ?? "Datei";
    }

    private JsonObject OpenAttachment(string? id, string project, string file)
    {
        var reply = new JsonObject { ["id"] = id };
        var intent = new Intent(Intent.ActionView).SetDataAndType(FileProvider.AttachmentUri(project, file), FileProvider.MimeOf(file))!
            .AddFlags(ActivityFlags.GrantReadUriPermission);
        try
        {
            StartActivity(intent);
        }
        catch (ActivityNotFoundException)
        {
            reply["error"] = $"Auf diesem Handy ist keine App, die {System.IO.Path.GetExtension(file)}-Dateien öffnet";
        }
        return reply;
    }

    // ------------------------------------------------------------------
    // Hilfsklassen für die WebView
    // ------------------------------------------------------------------

    private sealed class Bridge(MainActivity owner) : BoardBridge
    {
        public override void OnMessage(string? message)
        {
            if (message is not null) owner.OnBridgeMessage(message);
        }
    }

    private sealed class Client(MainActivity owner) : WebViewClient
    {
        public override WebResourceResponse? ShouldInterceptRequest(WebView? view, IWebResourceRequest? request)
        {
            if (request?.Url is not { } url || url.Host != Host) return base.ShouldInterceptRequest(view, request);
            try
            {
                var path = url.EncodedPath ?? "/";
                if (path.StartsWith("/api/", StringComparison.Ordinal)) // nur Bilder der Anhänge (<img>), alles andere läuft über bridge.js
                {
                    var r = Backend.Instance.Api.Handle("GET", path, url.EncodedQuery, null);
                    return r.Status == 200 ? new WebResourceResponse(r.ContentType.Split(';')[0], null, new MemoryStream(r.Body)) : NotFound();
                }
                if (path == "/bridge.js") return Respond(owner.Assets!.Open("bridge.js"), "bridge.js");
                if (BoardApi.StaticPath(path) is not { } file) return NotFound();
                var stream = owner.Assets!.Open("web/" + file);
                if (file != BoardApi.StartPage) return Respond(stream, file);
                using var reader = new StreamReader(stream, Encoding.UTF8);
                var html = reader.ReadToEnd().Replace("<head>", "<head>\n  <script src=\"/bridge.js\"></script>");
                return Respond(new MemoryStream(Encoding.UTF8.GetBytes(html)), file);
            }
            catch (Java.IO.IOException)
            {
                return NotFound();
            }
            catch (FileNotFoundException)
            {
                return NotFound();
            }
        }

        private static WebResourceResponse Respond(Stream content, string file) =>
            new(BoardApi.MimeType(file).Split(';')[0], "utf-8", content);

        private static WebResourceResponse NotFound() =>
            new("text/plain", "utf-8", 404, "Not Found", new Dictionary<string, string>(), new MemoryStream("Nicht gefunden"u8.ToArray()));

        public override bool ShouldOverrideUrlLoading(WebView? view, IWebResourceRequest? request)
        {
            // nur die eigene Oberfläche in der App – alles andere im Browser
            if (request?.Url is not { } url || (url.Scheme == "https" && url.Host == Host)) return false;
            if (url.Scheme is "https" or "http") Backend.OpenBrowser(url.ToString()!);
            return true;
        }

        public override bool OnRenderProcessGone(WebView? view, RenderProcessGoneDetail? detail)
        {
            owner.Recreate(); // vom System wegen Speichermangel beendet: neu laden statt abstürzen
            return true;
        }
    }

    private sealed class Chrome(MainActivity owner) : WebChromeClient
    {
        public override bool OnShowFileChooser(WebView? webView, IValueCallback? filePathCallback, FileChooserParams? fileChooserParams) =>
            filePathCallback is not null && owner.PickFile(filePathCallback);
    }

    private sealed class ValueCallback(Action<string?> action) : Java.Lang.Object, IValueCallback
    {
        public void OnReceiveValue(Java.Lang.Object? value) => action(value?.ToString());
    }

    private sealed class BackCallback(Action action) : Java.Lang.Object, IOnBackInvokedCallback
    {
        public void OnBackInvoked() => action();
    }

    private sealed class InsetsListener : Java.Lang.Object, View.IOnApplyWindowInsetsListener
    {
        public WindowInsets OnApplyWindowInsets(View v, WindowInsets insets)
        {
            if (OperatingSystem.IsAndroidVersionAtLeast(30))
            {
                var i = insets.GetInsets(WindowInsets.Type.SystemBars() | WindowInsets.Type.DisplayCutout() | WindowInsets.Type.Ime());
                v.SetPadding(i.Left, i.Top, i.Right, i.Bottom);
                return WindowInsets.Consumed;
            }
#pragma warning disable CA1422
            v.SetPadding(insets.SystemWindowInsetLeft, insets.SystemWindowInsetTop, insets.SystemWindowInsetRight, insets.SystemWindowInsetBottom);
            return insets.ConsumeSystemWindowInsets()!;
#pragma warning restore CA1422
        }
    }
}
