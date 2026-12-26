using System.Diagnostics;
using System.IO;
using System.Windows;
using ProjektStatusBoard.Core;
using Forms = System.Windows.Forms;

namespace ProjektStatusBoard;

/// <summary>
/// Selbst gewählter Datenordner (Infobereich → "Datenordner wählen …"), z. B. der App-Ordner in OneDrive,
/// den auch die Android-App benutzt. --data hat Vorrang.
/// </summary>
internal static class DataLocation
{
    private const string AppFolder = "Projekt-Status-Board";

    private static string SettingFile => Path.Combine(App.LocalAppDir, "datenordner.txt");

    /// <summary>null = Standard (Ordner "daten" neben der EXE)</summary>
    public static string? Saved
    {
        get
        {
            try
            {
                var path = File.Exists(SettingFile) ? File.ReadAllText(SettingFile).Trim() : "";
                return Path.IsPathFullyQualified(path) ? path : null;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                return null;
            }
        }
    }

    /// <returns>true, wenn das Programm mit dem neuen Ordner neu starten soll</returns>
    public static bool Choose(string currentDir)
    {
        var oneDrive = Environment.GetEnvironmentVariable("OneDriveConsumer") ?? Environment.GetEnvironmentVariable("OneDrive");
        // OneDrive benennt den Ordner je nach Kontosprache
        string[] candidates = oneDrive is null ? [] :
        [
            Path.Combine(oneDrive, "Anwendungen", AppFolder), Path.Combine(oneDrive, "Apps", AppFolder),
            Path.Combine(oneDrive, "Anwendungen"), Path.Combine(oneDrive, "Apps")
        ];
        using var dialog = new Forms.FolderBrowserDialog
        {
            Description = "Ordner, in dem die Projekte liegen (für den Abgleich mit dem Handy: OneDrive → Anwendungen bzw. Apps → Projekt-Status-Board)",
            UseDescriptionForTitle = true,
            InitialDirectory = candidates.FirstOrDefault(Directory.Exists) ?? currentDir
        };
        if (dialog.ShowDialog() != Forms.DialogResult.OK) return false;
        var target = Path.GetFullPath(dialog.SelectedPath);
        if (string.Equals(target.TrimEnd('\\'), currentDir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) return false;

        try
        {
            var existing = Projects(target);
            var missing = Projects(currentDir).Except(existing, StringComparer.OrdinalIgnoreCase).ToList();
            var sameName = Projects(currentDir).Intersect(existing, StringComparer.OrdinalIgnoreCase).ToList();
            if (sameName.Count > 0 && MessageBox.Show(
                    $"Diese Projekte gibt es in beiden Ordnern:\n{string.Join("\n", sameName.Select(p => "  • " + p))}\n\n" +
                    "Danach gilt der Stand aus dem neuen Ordner. Der bisherige wird nicht übernommen, bleibt aber im alten Ordner erhalten.\n\nTrotzdem wechseln?",
                    "Datenordner wechseln", MessageBoxButton.YesNo, MessageBoxImage.Warning, MessageBoxResult.No) != MessageBoxResult.Yes) return false;
            if (missing.Count > 0)
            {
                var answer = MessageBox.Show(
                    $"Neuer Datenordner:\n{target}\n\nDiese Projekte gibt es dort noch nicht:\n{string.Join("\n", missing.Select(p => "  • " + p))}\n\n" +
                    "Dorthin kopieren? Im bisherigen Ordner bleibt alles unverändert.",
                    "Datenordner wechseln", MessageBoxButton.YesNoCancel, MessageBoxImage.Question);
                if (answer == MessageBoxResult.Cancel) return false;
                if (answer == MessageBoxResult.Yes) foreach (var project in missing) CopyDirectory(Path.Combine(currentDir, project), Path.Combine(target, project));
            }
            Directory.CreateDirectory(App.LocalAppDir);
            File.WriteAllText(SettingFile, target);
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            MessageBox.Show($"Der Datenordner wurde nicht gewechselt:\n{ex.Message}", "Projekt-Status-Board", MessageBoxButton.OK, MessageBoxImage.Warning);
            return false;
        }
    }

    public static void StartAgain(string[] args) => Process.Start(new ProcessStartInfo(Environment.ProcessPath!, args) { UseShellExecute = true });

    private static List<string> Projects(string dir) => !Directory.Exists(dir) ? [] :
        [.. Directory.GetDirectories(dir).Where(d => File.Exists(Path.Combine(d, "tasks.json"))).Select(d => Path.GetFileName(d)).Where(n => n != BoardStore.TrashDirName)];

    private static void CopyDirectory(string source, string target)
    {
        Directory.CreateDirectory(target);
        foreach (var file in Directory.GetFiles(source)) File.Copy(file, Path.Combine(target, Path.GetFileName(file)), overwrite: false);
        foreach (var dir in Directory.GetDirectories(source)) CopyDirectory(dir, Path.Combine(target, Path.GetFileName(dir)));
    }
}
