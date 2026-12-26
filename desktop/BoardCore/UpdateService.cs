using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace ProjektStatusBoard.Core;

/// <summary>Woher neue Versionen kommen: der Ordner "_updates" im Datenordner (PC) oder in OneDrive (Handy).</summary>
public interface IUpdateSource
{
    /// <returns>Inhalt von update.json; null = nichts bereitgestellt oder gerade nicht erreichbar eingerichtet</returns>
    Task<byte[]?> ReadManifestAsync(CancellationToken ct);
    /// <returns>false: angekündigt, aber noch nicht vollständig übertragen</returns>
    Task<bool> IsThereAsync(UpdateFile file, CancellationToken ct);
    Task DownloadAsync(UpdateFile file, Action<Stream> write, CancellationToken ct);
}

public sealed record UpdateFile(string Name, long Size, string Sha256);

/// <summary>
/// Neue Versionen erkennen, laden und prüfen; das Einspielen übernimmt die jeweilige App (install).
/// update.json ist mit dem Schlüssel der Android-App unterschrieben: Nur wer ihn hat, kann dem Board ein Programm unterschieben.
/// </summary>
/// <param name="platform">"desktop" oder "android" (Abschnitt in update.json)</param>
/// <param name="workDir">Ablage während des Ladens</param>
/// <param name="install">bekommt die geprüfte Datei</param>
public sealed class UpdateService(string platform, IUpdateSource source, string workDir, Action<string> install, string publicKey = UpdateService.PublicKey)
{
    public const string DirName = "_updates";
    public const string ManifestName = "update.json";
    /// <summary>öffentlicher Teil des Signaturschlüssels der Android-App (DevHost --update-key gibt ihn aus)</summary>
    public const string PublicKey = "MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA9/pd10zbIYkOcbilTlxSPvINSLOfnbUWzMtkgVFgPpK/zqcL2LTYCGmC3UutbTzvTuBKO9w0lRdEIrUx18j5m4JB5PVpOZNBcQBXPA8VA4N2JAy2EsZE5R0R+jHl9PRons6zb9Mazrv/sR+H0WvAZN64K3oDTTKJU64nWrWVQ8YsmRyGANSRUXym6sYcy83KNqNnqm/M50K2UQOJLfXik3lxyGbS6u3rE1SVWgS2xDyHmwXJX1izu2ZhtDcg+KyaSWiRyc/DnVGmF5LnRZ0wIO5VipfoB5sPVUHztg3hxdlTIZjI9MtbFwO8E2vFoFGhU8dZePpUDZy1DEUasXUuueoueNcSFANH1bgnu9iAx6hh08kxm+qB2PYb/BqiI9By5MYx3xbd06hcQWNKHE+wnrBnTdpCse0NUsatgJw4MpSLiHuKVlDKYcUp/UUutZpjqrr8v07B8oa2iNuIV99xSE0AL2p9QUDK9Vy/X+p3JLa1oIZZ41eocRWu1uhYkTcTAgMBAAE=";

    private sealed record Offer(string Version, string Notes, UpdateFile File);

    private readonly SemaphoreSlim _busy = new(1, 1);
    private volatile Offer? _offer;
    private volatile string _state = "idle"; // idle, checking, loading, installing
    private volatile string? _error;
    private long _loaded;
    private DateTime _checkedAt;

    /// <summary>gerade erst entdeckte Version (einmal je Version)</summary>
    public event Action<string>? Found;

    public JsonObject Status()
    {
        var offer = _offer;
        return new JsonObject
        {
            ["available"] = true,
            ["current"] = BoardApi.AppVersion,
            ["version"] = offer?.Version,
            ["notes"] = offer?.Notes,
            ["state"] = _state,
            ["progress"] = offer is null || _state != "loading" ? 0 : (int)(Interlocked.Read(ref _loaded) * 100 / Math.Max(1, offer.File.Size)),
            ["error"] = _error
        };
    }

    /// <param name="report">Fehler melden (von Hand gesucht); sonst bleibt es still, wenn etwa das Netz fehlt</param>
    public async Task CheckAsync(bool report = false)
    {
        if (_state != "idle") return; // sucht oder lädt schon
        if (report) _state = "checking";
        await _busy.WaitAsync();
        try
        {
            _checkedAt = DateTime.UtcNow;
            var before = _offer?.Version;
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            // eigener Thread: der Aufruf kommt am PC aus dem Fensterthread, und OneDrive holt die Datei womöglich erst
            var offer = await Task.Run(async () =>
            {
                var found = Read(await source.ReadManifestAsync(timeout.Token));
                return found is not null && await source.IsThereAsync(found.File, timeout.Token) ? found : null;
            }, timeout.Token);
            _offer = offer;
            _error = null;
            if (offer is null && Directory.Exists(workDir)) Directory.Delete(workDir, recursive: true); // Geladenes vom letzten Update
            if (offer is not null && offer.Version != before) Found?.Invoke(offer.Version);
        }
        catch (Exception ex)
        {
            if (report) _error = Describe(ex);
        }
        finally
        {
            if (report) _state = "idle";
            _busy.Release();
        }
    }

    /// <summary>Nachsehen, wenn das letzte Mal länger her ist.</summary>
    public Task CheckIfDueAsync(TimeSpan interval) => DateTime.UtcNow - _checkedAt < interval ? Task.CompletedTask : CheckAsync();

    /// <summary>Laden, prüfen, einspielen. Läuft im Hintergrund, den Stand zeigt Status().</summary>
    public async Task InstallAsync()
    {
        if (_offer is not { } offer || _state != "idle") return;
        _state = "loading";
        await _busy.WaitAsync();
        try
        {
            _error = null;
            Interlocked.Exchange(ref _loaded, 0);
            Directory.CreateDirectory(workDir);
            var target = Path.Combine(workDir, offer.File.Name);
            if (!await MatchesAsync(target, offer.File))
            {
                foreach (var old in Directory.GetFiles(workDir)) File.Delete(old);
                var part = target + ".teil";
                using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(15));
                await Task.Run(() => source.DownloadAsync(offer.File, content =>
                {
                    using var file = File.Create(part);
                    var buffer = new byte[81920];
                    for (int n; (n = content.Read(buffer)) > 0;)
                    {
                        timeout.Token.ThrowIfCancellationRequested();
                        if (Interlocked.Add(ref _loaded, n) > offer.File.Size) throw new InvalidDataException("Die Datei ist größer als angekündigt");
                        file.Write(buffer, 0, n);
                    }
                }, timeout.Token), timeout.Token);
                if (!await MatchesAsync(part, offer.File))
                {
                    File.Delete(part);
                    throw new InvalidDataException("Die Datei ist unvollständig oder verändert und wurde nicht installiert");
                }
                File.Move(part, target);
            }
            _state = "installing";
            install(target);
        }
        catch (Exception ex)
        {
            _error = Describe(ex);
        }
        finally
        {
            _state = "idle";
            _busy.Release();
        }
    }

    private static async Task<bool> MatchesAsync(string path, UpdateFile expected)
    {
        if (!File.Exists(path) || new FileInfo(path).Length != expected.Size) return false;
        await using var stream = File.OpenRead(path);
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(stream)) == expected.Sha256;
    }

    // null = nichts Neueres für diese Plattform; Ausnahme = nicht vertrauenswürdig
    private Offer? Read(byte[]? manifest)
    {
        if (manifest is null) return null;
        var outer = JsonNode.Parse(manifest) as JsonObject ?? throw new InvalidDataException("update.json ist nicht lesbar");
        var payload = (string?)outer["payload"] ?? "";
        using var rsa = RSA.Create();
        rsa.ImportSubjectPublicKeyInfo(Convert.FromBase64String(publicKey), out _);
        if (!rsa.VerifyData(Encoding.UTF8.GetBytes(payload), Convert.FromBase64String((string?)outer["signature"] ?? ""), HashAlgorithmName.SHA256, RSASignaturePadding.Pss))
        {
            throw new InvalidDataException("Die Unterschrift des Updates stimmt nicht, es wird nicht installiert");
        }
        if (JsonNode.Parse(payload) is not JsonObject p || p[platform] is not JsonObject f) return null;
        var version = (string)p["version"]!;
        if (Version.Parse(version) <= Version.Parse(BoardApi.AppVersion)) return null;
        var name = (string)f["file"]!;
        if (name != Path.GetFileName(name) || name.StartsWith('.')) throw new InvalidDataException("Ungültiger Dateiname im Update");
        return new Offer(version, (string?)p["notes"] ?? "", new UpdateFile(name, (long)f["size"]!, (string)f["sha256"]!));
    }

    private static string Describe(Exception ex) => ex switch
    {
        HttpRequestException { StatusCode: null } or OperationCanceledException => "Keine Verbindung zu OneDrive",
        JsonException or FormatException => "update.json ist nicht lesbar",
        _ => ex.Message
    };
}

/// <summary>PC: OneDrive überträgt den Ordner selbst, hier wird nur gelesen.</summary>
public sealed class FolderUpdateSource(string dataDir) : IUpdateSource
{
    private readonly string _dir = Path.Combine(dataDir, UpdateService.DirName);

    public async Task<byte[]?> ReadManifestAsync(CancellationToken ct)
    {
        var path = Path.Combine(_dir, UpdateService.ManifestName);
        return File.Exists(path) ? await File.ReadAllBytesAsync(path, ct) : null;
    }

    public Task<bool> IsThereAsync(UpdateFile file, CancellationToken ct)
    {
        var info = new FileInfo(Path.Combine(_dir, file.Name));
        return Task.FromResult(info.Exists && info.Length == file.Size);
    }

    public Task DownloadAsync(UpdateFile file, Action<Stream> write, CancellationToken ct)
    {
        using var stream = new FileStream(Path.Combine(_dir, file.Name), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        write(stream);
        return Task.CompletedTask;
    }
}

/// <summary>Handy: derselbe Ordner über das angemeldete OneDrive-Konto.</summary>
public sealed class CloudUpdateSource(OneDriveClient cloud, Func<bool> signedIn) : IUpdateSource
{
    public async Task<byte[]?> ReadManifestAsync(CancellationToken ct) =>
        signedIn() && await cloud.FindAsync($"{UpdateService.DirName}/{UpdateService.ManifestName}", ct) is { } item ? await cloud.DownloadAsync(item.Id, ct) : null;

    public async Task<bool> IsThereAsync(UpdateFile file, CancellationToken ct) => await cloud.FindAsync($"{UpdateService.DirName}/{file.Name}", ct) is not null;

    public async Task DownloadAsync(UpdateFile file, Action<Stream> write, CancellationToken ct)
    {
        var item = await cloud.FindAsync($"{UpdateService.DirName}/{file.Name}", ct) ?? throw new IOException("Das Update liegt noch nicht vollständig in OneDrive");
        await cloud.DownloadAsync(item.Id, write, ct);
    }
}
