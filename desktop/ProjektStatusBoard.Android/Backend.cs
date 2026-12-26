using Android.Content;
using ProjektStatusBoard.Core;

namespace ProjektStatusBoard.Mobile;

/// <summary>Datenablage, API und OneDrive-Abgleich – einmal je App, unabhängig davon, ob das Fenster neu entsteht.</summary>
internal sealed class Backend
{
    public const string RedirectUri = "projektstatusboard://auth";

    private static readonly Lazy<Backend> Lazy = new(() => new Backend(Application.Context));
    public static Backend Instance => Lazy.Value;

    public BoardApi Api { get; }
    public CloudService Cloud { get; }
    public UpdateService Updates { get; }

    private Backend(Context context)
    {
        // interner Speicher der App: für andere Apps nicht lesbar
        var root = context.FilesDir!.AbsolutePath;
        var store = new BoardStore(Path.Combine(root, "daten")) { DemoData = false };
        var stateDir = Path.Combine(root, "abgleich");
        // eigener Handler: entfernt den Zugangsschlüssel bei der Weiterleitung zum Datei-Server von OneDrive
        var http = new HttpClient(new SocketsHttpHandler { ConnectTimeout = TimeSpan.FromSeconds(15) }) { Timeout = TimeSpan.FromSeconds(60) };
        var secrets = new KeystoreSecrets(context);
        var account = new CloudAccount(http, secrets, RedirectUri);
        var client = new OneDriveClient(http, account.GetAccessTokenAsync);
#if DEBUG
        // nur Testversion: nachgebautes OneDrive (tests/fake-onedrive.mjs) statt Microsoft
        var testServer = Path.Combine(root, "test-server.txt");
        if (File.Exists(testServer))
        {
            var url = File.ReadAllText(testServer).Trim();
            account = new CloudAccount(http, secrets, RedirectUri, url + "/oauth");
            client = new OneDriveClient(http, account.GetAccessTokenAsync, url + "/v1.0");
        }
#endif
        var sync = new CloudSync(store, client, Path.Combine(stateDir, "projekte"));
        Cloud = new CloudService(sync, account, OpenBrowser, Path.Combine(stateDir, "zuletzt.txt"));
        Updates = new UpdateService("android", new CloudUpdateSource(client, () => account.SignedIn), FileProvider.UpdateDir, InstallUpdate);
        // nach jedem Abgleich ist das Netz sicher da; einmal je Viertelstunde genügt
        Cloud.StatusChanged += changed => { if (Cloud.Status() is var s && !(bool)s["running"]! && (bool)s["signedIn"]!) _ = Updates.CheckIfDueAsync(TimeSpan.FromMinutes(15)); };
        Api = new BoardApi(store, Cloud, Updates);
    }

    // Android zeigt sein eigenes Fenster zum Bestätigen und prüft, ob die APK vom selben Schlüssel stammt
    private static void InstallUpdate(string file)
    {
        var intent = new Intent(Intent.ActionView).SetDataAndType(FileProvider.UpdateUri(file), "application/vnd.android.package-archive")!
            .AddFlags(ActivityFlags.GrantReadUriPermission | ActivityFlags.NewTask | ActivityFlags.ClearTask); // kein liegengebliebenes Fenster vom letzten Mal
        Application.Context.StartActivity(intent);
    }

    public static void OpenBrowser(string url)
    {
#if DEBUG
        var root = Application.Context.FilesDir!.AbsolutePath;
        if (File.Exists(Path.Combine(root, "test-server.txt")))
        {
            File.WriteAllText(Path.Combine(root, "browser.txt"), url);
            return;
        }
#endif
        var intent = new Intent(Intent.ActionView, Android.Net.Uri.Parse(url));
        intent.AddFlags(ActivityFlags.NewTask);
        Application.Context.StartActivity(intent);
    }
}
