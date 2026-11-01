using Microsoft.Win32;

namespace ProjektStatusBoard;

/// <summary>
/// "Mit Windows starten": Eintrag unter HKCU\Software\Microsoft\Windows\CurrentVersion\Run
/// (nur für den angemeldeten Benutzer, keine Administratorrechte nötig). Startet unsichtbar im Infobereich.
/// </summary>
internal static class Autostart
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string ValueName = "Projekt-Status-Board";

    private static string Command => $"\"{Environment.ProcessPath}\" --minimized";

    public static bool IsEnabled
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey);
            return key?.GetValue(ValueName) is string value && value.Length > 0;
        }
    }

    /// <summary>true, wenn der Eintrag auf genau dieses Programm zeigt (nach Verschieben der EXE nicht mehr)</summary>
    public static bool PointsToThisExe
    {
        get
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey);
            return key?.GetValue(ValueName) is string value && string.Equals(value, Command, StringComparison.OrdinalIgnoreCase);
        }
    }

    public static void Set(bool enabled)
    {
        using var key = Registry.CurrentUser.CreateSubKey(RunKey, writable: true);
        if (enabled) key.SetValue(ValueName, Command);
        else key.DeleteValue(ValueName, throwOnMissingValue: false);
    }
}
