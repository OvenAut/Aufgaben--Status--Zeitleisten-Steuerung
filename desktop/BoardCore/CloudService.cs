using System.Globalization;
using System.Text.Json.Nodes;

namespace ProjektStatusBoard.Core;

/// <summary>
/// Verbindet Konto und Abgleich für die Oberfläche (/api/sync): startet nach Änderungen verzögert,
/// merkt sich den letzten Erfolg und meldet Änderungen über StatusChanged.
/// </summary>
public sealed class CloudService(CloudSync sync, CloudAccount account, Action<string> openBrowser, string statusFile)
{
    private readonly object _lock = new();
    private CancellationTokenSource? _delay;
    private Task? _current;
    private bool _again;
    private string? _error;

    /// <summary>Abgleich begonnen oder beendet; Parameter: Projekte, deren Stand sich lokal geändert hat</summary>
    public event Action<List<string>>? StatusChanged;

    public JsonObject Status()
    {
        lock (_lock)
        {
            return new JsonObject
            {
                ["available"] = true,
                ["signedIn"] = account.SignedIn,
                ["clientId"] = account.ClientId,
                ["running"] = _current is not null,
                ["lastSync"] = File.Exists(statusFile) ? File.ReadAllText(statusFile) : null,
                ["error"] = _error
            };
        }
    }

    public void SignIn(string clientId)
    {
        openBrowser(account.BeginSignIn(clientId));
        SetError(null);
    }

    public async Task CompleteSignInAsync(string callbackUri)
    {
        try
        {
            await account.CompleteSignInAsync(callbackUri, CancellationToken.None);
            sync.Forget(); // eventuell ein anderes Konto
            SetError(null);
        }
        catch (Exception ex)
        {
            SetError(Describe(ex));
            return;
        }
        await RunAsync();
    }

    public void SignOut()
    {
        account.SignOut();
        sync.Forget();
        try { File.Delete(statusFile); } catch (IOException) { }
        SetError(null);
    }

    /// <summary>Nach einer Änderung: kurz warten, ob noch mehr kommt.</summary>
    public void Schedule(int delayMs = 3000)
    {
        if (!account.SignedIn) return;
        CancellationToken token;
        lock (_lock)
        {
            _delay?.Cancel();
            _delay = new CancellationTokenSource();
            token = _delay.Token;
        }
        _ = Task.Run(async () =>
        {
            try { await Task.Delay(delayMs, token); } catch (OperationCanceledException) { return; }
            await RunAsync();
        }, CancellationToken.None);
    }

    /// <summary>Jetzt abgleichen; läuft schon ein Abgleich, folgt danach noch einer.</summary>
    public Task RunAsync()
    {
        lock (_lock)
        {
            if (!account.SignedIn) return Task.CompletedTask;
            if (_current is not null)
            {
                _again = true;
                return _current;
            }
            return _current = Task.Run(RunCoreAsync);
        }
    }

    /// <summary>Anhang aus OneDrive holen, wenn man ihn ansehen will.</summary>
    /// <returns>null = da, sonst die Fehlermeldung</returns>
    public async Task<string?> FetchAttachmentAsync(string project, string file)
    {
        if (!account.SignedIn) return "Die Datei liegt nicht auf diesem Gerät und der Abgleich mit OneDrive ist nicht eingerichtet";
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(10));
            return await sync.FetchAttachmentAsync(project, file, timeout.Token) ? null : "Die Datei liegt noch nicht in OneDrive. Bitte später noch einmal versuchen.";
        }
        catch (Exception ex)
        {
            return ex is HttpRequestException { StatusCode: null } or OperationCanceledException or IOException ? "Keine Verbindung zu OneDrive" : ex.Message;
        }
    }

    private async Task RunCoreAsync()
    {
        StatusChanged?.Invoke([]);
        while (true)
        {
            List<string> changed = [];
            string? error = null;
            try
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(2));
                changed = await sync.RunAsync(timeout.Token);
                BoardStore.WriteFileAtomic(statusFile, DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture));
                // Aufgaben sind fertig und gleich zu sehen; Dateien dürfen länger dauern
                if (changed.Count > 0) StatusChanged?.Invoke(changed);
                changed = [];
                using var uploads = new CancellationTokenSource(TimeSpan.FromMinutes(20));
                await sync.SyncAttachmentsAsync(() => { lock (_lock) return _again; }, uploads.Token);
            }
            catch (CloudSyncException ex)
            {
                changed = ex.Changed;
                error = ex.Message;
            }
            catch (Exception ex)
            {
                error = Describe(ex);
            }
            bool done;
            lock (_lock)
            {
                _error = error;
                done = !_again;
                _again = false;
                if (done) _current = null;
            }
            StatusChanged?.Invoke(changed);
            if (done) return;
        }
    }

    private void SetError(string? error)
    {
        lock (_lock) _error = error;
        StatusChanged?.Invoke([]);
    }

    private static string Describe(Exception ex) => ex switch
    {
        HttpRequestException { StatusCode: null } or OperationCanceledException => "Keine Verbindung zu OneDrive – wird später nachgeholt",
        _ => ex.Message
    };
}
