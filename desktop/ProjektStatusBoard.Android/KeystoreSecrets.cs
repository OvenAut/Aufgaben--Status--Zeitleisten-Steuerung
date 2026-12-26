using System.Text;
using Android.Content;
using Android.Runtime;
using Android.Security.Keystore;
using Java.Security;
using Javax.Crypto;
using Javax.Crypto.Spec;
using ProjektStatusBoard.Core;

namespace ProjektStatusBoard.Mobile;

/// <summary>
/// Legt den Anmeldeschlüssel verschlüsselt ab (AES-GCM). Der Schlüssel dazu liegt im Android Keystore
/// und kann das Gerät nicht verlassen.
/// </summary>
internal sealed class KeystoreSecrets(Context context) : ISecretStore
{
    private const string Alias = "projekt-board";
    private const string Provider = "AndroidKeyStore";
    private const string Transformation = "AES/GCM/NoPadding";
    private const int IvLength = 12;

    private readonly ISharedPreferences _prefs = context.GetSharedPreferences("konto", FileCreationMode.Private)!;
    private readonly object _lock = new();

    public string? Load(string key)
    {
        lock (_lock)
        {
            if (_prefs.GetString(key, null) is not { } stored) return null;
            try
            {
                var bytes = Convert.FromBase64String(stored);
                var cipher = Cipher.GetInstance(Transformation)!;
                cipher.Init(Javax.Crypto.CipherMode.DecryptMode, Key(), new GCMParameterSpec(128, bytes, 0, IvLength));
                return Encoding.UTF8.GetString(cipher.DoFinal(bytes, IvLength, bytes.Length - IvLength)!);
            }
            catch (Exception ex) when (ex is GeneralSecurityException or FormatException)
            {
                return null; // nicht mehr lesbar (z. B. Schlüssel vom System entfernt): neu anmelden
            }
        }
    }

    public void Save(string key, string? value)
    {
        lock (_lock)
        {
            using var editor = _prefs.Edit()!;
            if (value is null)
            {
                editor.Remove(key);
            }
            else
            {
                var cipher = Cipher.GetInstance(Transformation)!;
                cipher.Init(Javax.Crypto.CipherMode.EncryptMode, Key());
                var data = cipher.DoFinal(Encoding.UTF8.GetBytes(value))!;
                editor.PutString(key, Convert.ToBase64String([.. cipher.GetIV()!, .. data]));
            }
            editor.Commit();
        }
    }

    private static IKey Key()
    {
        var store = KeyStore.GetInstance(Provider)!;
        store.Load(null);
        if (store.GetKey(Alias, null) is { } existing) return existing;
        var generator = KeyGenerator.GetInstance(KeyProperties.KeyAlgorithmAes, Provider)!;
        generator.Init(new KeyGenParameterSpec.Builder(Alias, KeyStorePurpose.Encrypt | KeyStorePurpose.Decrypt)
            .SetBlockModes(KeyProperties.BlockModeGcm)!
            .SetEncryptionPaddings(KeyProperties.EncryptionPaddingNone)!
            .SetKeySize(256)!
            .Build());
        return generator.GenerateKey()!;
    }
}
