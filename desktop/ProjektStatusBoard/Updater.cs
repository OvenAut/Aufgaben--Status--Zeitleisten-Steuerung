using System.IO;
using System.Windows;
using System.Windows.Threading;
using ProjektStatusBoard.Core;

namespace ProjektStatusBoard;

/// <summary>
/// Neue Version einspielen: Eine laufende EXE lässt sich umbenennen, aber nicht überschreiben. Deshalb wird sie zu "….alt",
/// die neue kommt an ihren Platz und das Programm startet neu. Verknüpfungen und Autostart gelten so weiter.
/// </summary>
internal static class Updater
{
    private const string OldSuffix = ".alt", NewSuffix = ".neu";

    public static UpdateService Create(string dataDir) =>
        new("desktop", new FolderUpdateSource(dataDir), Path.Combine(App.LocalAppDir, "updates"), Install);

    /// <summary>Kurz nach dem Start und dann jede halbe Stunde nachsehen, auch wenn nur das Symbol im Infobereich läuft.</summary>
    public static void Watch(UpdateService updates)
    {
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
        timer.Tick += (_, _) =>
        {
            timer.Interval = TimeSpan.FromMinutes(30);
            _ = updates.CheckAsync();
        };
        timer.Start();
    }

    private static void Install(string file)
    {
        var exe = Environment.ProcessPath!;
        try
        {
            File.Copy(file, exe + NewSuffix, overwrite: true);
            File.Delete(exe + OldSuffix);
            File.Move(exe, exe + OldSuffix);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            throw new IOException($"Das Programm lässt sich in seinem Ordner nicht ersetzen ({ex.Message})", ex);
        }
        try
        {
            File.Move(exe + NewSuffix, exe);
        }
        catch (Exception)
        {
            File.Move(exe + OldSuffix, exe); // die bisherige Version bleibt benutzbar
            throw;
        }
        Application.Current.Dispatcher.BeginInvoke(() =>
        {
            ((App)Application.Current).RestartAfterUpdate();
            (Application.Current.MainWindow as MainWindow)?.RequestExit(); // wartet offene Speicherungen ab
        });
    }

    /// <summary>Vorgänger löschen, sobald er wirklich beendet ist.</summary>
    public static async Task RemoveOldAsync()
    {
        var old = Environment.ProcessPath + OldSuffix;
        for (var i = 0; i < 20 && File.Exists(old); i++)
        {
            try { File.Delete(old); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { await Task.Delay(1000); }
        }
    }
}
