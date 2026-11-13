using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        using var window = new Form
        {
            Text = "Job Apply",
            ClientSize = new Size(300, 88),
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false,
            StartPosition = FormStartPosition.CenterScreen
        };
        var controls = new FlowLayoutPanel
        {
            Dock = DockStyle.Fill,
            Padding = new Padding(16),
            WrapContents = false
        };
        controls.Controls.Add(ButtonFor("Start", "Job Apply.cmd", window));
        controls.Controls.Add(ButtonFor("Stop", "Close Job Apply.cmd", window));
        window.Controls.Add(controls);
        Application.Run(window);
    }

    private static Button ButtonFor(string label, string script, IWin32Window owner)
    {
        var button = new Button { Text = label, AutoSize = true };
        button.Click += (_, _) =>
        {
            string path = Path.Combine(AppContext.BaseDirectory, script);
            if (!File.Exists(path))
            {
                MessageBox.Show(owner, $"Put Job Apply.exe in the project folder beside {script}.", "Job Apply");
                return;
            }
            try
            {
                using var process = Process.Start(new ProcessStartInfo(path)
                {
                    UseShellExecute = true,
                    WorkingDirectory = AppContext.BaseDirectory
                });
            }
            catch (Win32Exception error)
            {
                MessageBox.Show(owner, error.Message, "Job Apply");
            }
        };
        return button;
    }
}
