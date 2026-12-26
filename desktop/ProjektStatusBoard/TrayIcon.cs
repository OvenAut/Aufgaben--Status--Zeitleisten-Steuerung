using System.IO;
using System.Windows;
using Forms = System.Windows.Forms;

namespace ProjektStatusBoard;

/// <summary>
/// Symbol im Infobereich der Taskleiste (neben der Uhr):
/// Klick öffnet das Fenster, Rechtsklick zeigt Öffnen / Datenordner wählen / Mit Windows starten / Beenden.
/// </summary>
internal sealed class TrayIcon : IDisposable
{
    private readonly Forms.NotifyIcon _icon;
    private readonly MainWindow _window;
    private readonly Forms.ToolStripMenuItem _autostartItem;

    private static string HintFlagFile => Path.Combine(App.LocalAppDir, "hinweis_infobereich_gezeigt");

    public TrayIcon(MainWindow window, string dataDir, bool keepAutostart)
    {
        _window = window;

        var menu = new Forms.ContextMenuStrip();
        var open = new Forms.ToolStripMenuItem("Öffnen", null, (_, _) => _window.BringToFront())
        {
            Font = new System.Drawing.Font(Forms.Control.DefaultFont, System.Drawing.FontStyle.Bold)
        };
        _autostartItem = new Forms.ToolStripMenuItem("Mit Windows starten", null, (_, _) => ToggleAutostart())
        {
            CheckOnClick = false
        };
        var folder = new Forms.ToolStripMenuItem("Datenordner wählen …", null, (_, _) => ChooseDataFolder(dataDir));
        var exit = new Forms.ToolStripMenuItem("Beenden", null, (_, _) => _window.RequestExit());
        menu.Items.AddRange([open, new Forms.ToolStripSeparator(), folder, _autostartItem, new Forms.ToolStripSeparator(), exit]);
        menu.Opening += (_, _) => _autostartItem.Checked = Autostart.IsEnabled;

        using var iconStream = Application.GetResourceStream(new Uri("pack://application:,,,/app.ico")).Stream;
        _icon = new Forms.NotifyIcon
        {
            Icon = new System.Drawing.Icon(iconStream, Forms.SystemInformation.SmallIconSize),
            Text = "Projekt-Status-Board",
            ContextMenuStrip = menu,
            Visible = true
        };
        _icon.MouseClick += (_, e) =>
        {
            if (e.Button == Forms.MouseButtons.Left) _window.BringToFront();
        };

        _icon.BalloonTipClicked += (_, _) =>
        {
            if (_updateBalloon) _window.BringToFront(); // dort steht der Hinweis mit „Installieren“
        };

        // Autostart-Eintrag einer verschobenen EXE auf den aktuellen Ort nachziehen (nicht, wenn sie nur mit --data ausprobiert wird)
        if (!keepAutostart && Autostart.IsEnabled && !Autostart.PointsToThisExe) TrySetAutostart(true);
    }

    private bool _updateBalloon;

    /// <summary>Neue Version melden, wenn das Fenster gerade nicht vorne ist</summary>
    public void ShowUpdate(string version)
    {
        if (_window.IsActive) return;
        _updateBalloon = true;
        _icon.ShowBalloonTip(8000, $"Version {version} ist da", "Hier klicken, um das Projekt-Status-Board zu aktualisieren.", Forms.ToolTipIcon.Info);
    }

    private void ChooseDataFolder(string current)
    {
        if (!DataLocation.Choose(current)) return;
        ((App)Application.Current).RestartAfterExit = true;
        _window.RequestExit(); // wartet offene Speicherungen ab
    }

    private void ToggleAutostart()
    {
        var enable = !Autostart.IsEnabled;
        if (TrySetAutostart(enable))
        {
            _updateBalloon = false;
            _icon.ShowBalloonTip(3000, "Projekt-Status-Board",
                enable ? "Startet ab jetzt mit Windows – unsichtbar hier im Infobereich." : "Startet nicht mehr automatisch mit Windows.",
                Forms.ToolTipIcon.Info);
        }
    }

    private bool TrySetAutostart(bool enable)
    {
        try
        {
            Autostart.Set(enable);
            return true;
        }
        catch (Exception ex)
        {
            MessageBox.Show($"Autostart konnte nicht geändert werden:\n{ex.Message}", "Projekt-Status-Board",
                MessageBoxButton.OK, MessageBoxImage.Warning);
            return false;
        }
    }

    /// <summary>Beim ersten Schließen einmalig erklären, wo das Programm weiterläuft.</summary>
    public void ShowHiddenHintOnce()
    {
        try
        {
            if (File.Exists(HintFlagFile)) return;
            Directory.CreateDirectory(App.LocalAppDir);
            File.WriteAllText(HintFlagFile, DateTime.Now.ToString("O"));
        }
        catch (Exception)
        {
            return;
        }
        _updateBalloon = false;
        _icon.ShowBalloonTip(5000, "Projekt-Status-Board läuft weiter",
            "Das Fenster ist im Infobereich. Klick auf das Symbol öffnet es wieder, Rechtsklick → Beenden schließt das Programm.",
            Forms.ToolTipIcon.Info);
    }

    public void Dispose()
    {
        _icon.Visible = false;
        _icon.Dispose();
    }
}
