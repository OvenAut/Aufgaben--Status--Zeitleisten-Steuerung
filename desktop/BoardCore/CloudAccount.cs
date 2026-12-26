using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace ProjektStatusBoard.Core;

/// <summary>Geheimnisse (Anmeldeschlüssel) geräteabhängig verschlüsselt ablegen</summary>
public interface ISecretStore
{
    string? Load(string key);
    void Save(string key, string? value);
}

/// <summary>
/// Anmeldung am persönlichen Microsoft-Konto (OAuth 2.0 mit PKCE, ohne Client-Geheimnis).
/// Das Passwort gibt der Benutzer nur im Browser bei Microsoft ein; die App sieht es nie.
/// </summary>
public sealed class CloudAccount(HttpClient http, ISecretStore secrets, string redirectUri, string authority = "https://login.microsoftonline.com/consumers/oauth2/v2.0")
{
    private const string Scope = "Files.ReadWrite.AppFolder offline_access";

    private readonly SemaphoreSlim _refreshing = new(1, 1);
    private string? _accessToken;
    private DateTime _validUntil;

    public string ClientId => secrets.Load("clientId") ?? "";
    public bool SignedIn => !string.IsNullOrEmpty(secrets.Load("refreshToken"));

    /// <summary>Beginnt die Anmeldung und liefert die Adresse, die im Browser zu öffnen ist.</summary>
    public string BeginSignIn(string clientId)
    {
        if (!Guid.TryParse(clientId.Trim(), out var id)) throw new ArgumentException("Die Anwendungs-ID hat die Form xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx");
        var verifier = RandomText();
        var state = RandomText();
        // dauerhaft ablegen: Android kann die App beenden, während der Browser offen ist
        secrets.Save("clientId", id.ToString());
        secrets.Save("verifier", verifier);
        secrets.Save("state", state);
        return $"{authority}/authorize?client_id={id}&response_type=code&redirect_uri={Uri.EscapeDataString(redirectUri)}" +
               $"&scope={Uri.EscapeDataString(Scope)}&state={state}&prompt=select_account" +
               $"&code_challenge={Base64Url(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)))}&code_challenge_method=S256";
    }

    /// <summary>Rückkehr aus dem Browser (redirectUri?code=…&amp;state=…)</summary>
    public async Task CompleteSignInAsync(string callbackUri, CancellationToken ct)
    {
        var values = BoardApi.ParseQuery(callbackUri.Contains('?') ? callbackUri[(callbackUri.IndexOf('?') + 1)..].Split('#')[0] : "");
        var expected = secrets.Load("state");
        var verifier = secrets.Load("verifier");
        // nur Antworten auf eine selbst begonnene Anmeldung annehmen
        if (string.IsNullOrEmpty(expected) || string.IsNullOrEmpty(verifier) || values.GetValueOrDefault("state") != expected)
        {
            throw new CloudSignInException("Die Antwort gehört zu keiner laufenden Anmeldung – bitte noch einmal anmelden");
        }
        secrets.Save("state", null);
        secrets.Save("verifier", null);
        if (values.GetValueOrDefault("code") is not { Length: > 0 } code)
        {
            throw new CloudSignInException(values.GetValueOrDefault("error") == "access_denied" ? "Anmeldung abgebrochen"
                : values.GetValueOrDefault("error_description") ?? "Anmeldung fehlgeschlagen");
        }
        await RequestTokenAsync(new() { ["grant_type"] = "authorization_code", ["code"] = code, ["code_verifier"] = verifier, ["redirect_uri"] = redirectUri }, ct);
    }

    public void SignOut()
    {
        _accessToken = null;
        secrets.Save("refreshToken", null);
    }

    public async Task<string> GetAccessTokenAsync(CancellationToken ct)
    {
        await _refreshing.WaitAsync(ct);
        try
        {
            if (_accessToken is not null && DateTime.UtcNow < _validUntil) return _accessToken;
            var refresh = secrets.Load("refreshToken");
            if (string.IsNullOrEmpty(refresh)) throw new CloudSignInException("Nicht bei OneDrive angemeldet");
            await RequestTokenAsync(new() { ["grant_type"] = "refresh_token", ["refresh_token"] = refresh }, ct);
            return _accessToken!;
        }
        finally
        {
            _refreshing.Release();
        }
    }

    private async Task RequestTokenAsync(Dictionary<string, string> form, CancellationToken ct)
    {
        form["client_id"] = ClientId;
        form["scope"] = Scope;
        using var response = await http.PostAsync($"{authority}/token", new FormUrlEncodedContent(form), ct);
        JsonObject? data = null;
        try { data = JsonNode.Parse(await response.Content.ReadAsByteArrayAsync(ct)) as JsonObject; } catch (System.Text.Json.JsonException) { }
        if (!response.IsSuccessStatusCode || (string?)data?["access_token"] is not { } token)
        {
            var error = (string?)data?["error"];
            if (error is "invalid_grant" or "interaction_required")
            {
                SignOut();
                throw new CloudSignInException("Die Anmeldung bei OneDrive ist abgelaufen – bitte neu anmelden");
            }
            var description = ((string?)data?["error_description"])?.Split('\n')[0];
            if (error is not null) throw new CloudSignInException($"Anmeldung abgelehnt: {description ?? error}");
            throw new HttpRequestException($"Anmeldedienst meldet Fehler {(int)response.StatusCode}");
        }
        _accessToken = token;
        _validUntil = DateTime.UtcNow.AddSeconds(((int?)data!["expires_in"] ?? 3600) - 120);
        if ((string?)data["refresh_token"] is { Length: > 0 } refresh) secrets.Save("refreshToken", refresh);
    }

    private static string RandomText() => Base64Url(RandomNumberGenerator.GetBytes(48));

    private static string Base64Url(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
