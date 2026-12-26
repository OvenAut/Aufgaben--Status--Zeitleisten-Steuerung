using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Xml.Linq;

/// <summary>
/// Unterschreibt update.json mit dem Schlüssel der Android-App (Pfad und Kennwort aus local.props, nicht im Repository).
/// Aufruf nur durch tools/publish-update.mjs.
/// </summary>
internal static class UpdateSigning
{
    public static string PublicKey(string propsFile)
    {
        using var rsa = Load(propsFile);
        return Convert.ToBase64String(rsa.ExportSubjectPublicKeyInfo());
    }

    public static string Sign(string propsFile, byte[] payload)
    {
        using var rsa = Load(propsFile);
        return Convert.ToBase64String(rsa.SignData(payload, HashAlgorithmName.SHA256, RSASignaturePadding.Pss));
    }

    private static RSA Load(string propsFile)
    {
        var props = XDocument.Load(propsFile);
        string Value(string name) => props.Descendants(name).First().Value;
        using var certificate = X509CertificateLoader.LoadPkcs12FromFile(Value("AndroidSigningKeyStore"), Value("AndroidSigningStorePass"));
        return certificate.GetRSAPrivateKey() ?? throw new InvalidOperationException("Im Schlüsselspeicher liegt kein RSA-Schlüssel");
    }
}
