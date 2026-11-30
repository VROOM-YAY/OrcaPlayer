// Entry point: single instance, paths, media engine discovery and start-up.
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace Orca
{
    public static class Program
    {
        public static string UserData;
        public static string WebViewData;
        public static string DebugPort;
        public static List<string> StartupPaths = new List<string>();
        static readonly string PipeName = "OrcaPlayer-" + Environment.UserName.Replace("\\", "_");
        static Mutex mutex;

        [STAThread]
        public static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string userDataArg = null;
            foreach (var a in args)
            {
                if (a.StartsWith("--user-data-dir=")) userDataArg = a.Substring("--user-data-dir=".Length).Trim('"');
                else if (a.StartsWith("--remote-debugging-port=")) DebugPort = a.Substring("--remote-debugging-port=".Length);
            }
            var paths = Library.CliPaths(args);

            if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("ORCA_TEST")))
            {
                bool first;
                mutex = new Mutex(true, @"Local\OrcaPlayer-single-instance", out first);
                if (!first) { HandOff(paths); return 0; }
            }

            UserData = userDataArg != null ? Path.GetFullPath(userDataArg)
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "OrcaPlayer");
            WebViewData = userDataArg != null ? Path.Combine(UserData, "WebView2")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OrcaPlayer", "WebView2");
            Directory.CreateDirectory(UserData);

            try { CoreWebView2Environment.GetAvailableBrowserVersionString(); }
            catch (WebView2RuntimeNotFoundException)
            {
                // Opened by the installer's "launch when done": stay quiet; the prompt shows when the user opens OrcaPlayer.
                if (Array.IndexOf(args, "--from-setup") >= 0) return 1;
                if (MessageBox.Show(
                    "OrcaPlayer needs the Microsoft Edge WebView2 Runtime, which is part of Windows 11 and most Windows 10 PCs, but is missing here.\n\nOpen the download page now?",
                    "OrcaPlayer", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
                {
                    try { System.Diagnostics.Process.Start("https://developer.microsoft.com/microsoft-edge/webview2/"); } catch { }
                }
                return 1;
            }

            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            Media.Ffmpeg = Find(exeDir, "ffmpeg.exe", @"node_modules\ffmpeg-static\ffmpeg.exe");
            Media.Ffprobe = Find(exeDir, "ffprobe.exe", @"node_modules\ffprobe-static\bin\win32\x64\ffprobe.exe");
            string ui = Path.Combine(exeDir, "ui");
            if (!File.Exists(Path.Combine(ui, "index.html"))) ui = Path.GetDirectoryName(Find(exeDir, @"ui\index.html", @"src\renderer\index.html"));

            StartupPaths.AddRange(paths);
            Proc.InitJob();
            Server.Start(ui);
            Media.GetEncoder();

            var form = new MainForm();
            if (mutex != null) StartPipeServer(form);
            Application.Run(form);
            return 0;
        }

        // Looks next to the executable first, then up the tree for a source checkout.
        static string Find(string exeDir, string packaged, string dev)
        {
            var p = Path.Combine(exeDir, packaged);
            if (File.Exists(p)) return p;
            var dir = new DirectoryInfo(exeDir);
            for (int i = 0; i < 6 && dir != null; i++, dir = dir.Parent)
            {
                var d = Path.Combine(dir.FullName, dev);
                if (File.Exists(d)) return d;
            }
            return p;
        }

        static void HandOff(List<string> paths)
        {
            try
            {
                using (var pipe = new NamedPipeClientStream(".", PipeName, PipeDirection.InOut))
                {
                    pipe.Connect(3000);
                    pipe.ReadMode = PipeTransmissionMode.Message;
                    var pidBytes = new byte[16];
                    int n = pipe.Read(pidBytes, 0, pidBytes.Length);
                    int pid;
                    if (int.TryParse(Encoding.ASCII.GetString(pidBytes, 0, n), out pid)) Native.AllowSetForegroundWindow(pid);
                    var bytes = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(paths));
                    pipe.Write(bytes, 0, bytes.Length);
                    pipe.Flush();
                    pipe.WaitForPipeDrain();
                }
            }
            catch { /* the first instance is closing */ }
        }

        static void StartPipeServer(MainForm form)
        {
            var t = new Thread(() =>
            {
                while (true)
                {
                    try
                    {
                        using (var pipe = new NamedPipeServerStream(PipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Message))
                        {
                            pipe.WaitForConnection();
                            var pid = Encoding.ASCII.GetBytes(System.Diagnostics.Process.GetCurrentProcess().Id.ToString());
                            pipe.Write(pid, 0, pid.Length);
                            pipe.Flush();
                            var ms = new MemoryStream();
                            var buf = new byte[4096];
                            do
                            {
                                int n = pipe.Read(buf, 0, buf.Length);
                                if (n <= 0) break;
                                ms.Write(buf, 0, n);
                            } while (!pipe.IsMessageComplete);
                            var list = new JavaScriptSerializer().Deserialize<List<string>>(Encoding.UTF8.GetString(ms.ToArray())) ?? new List<string>();
                            form.BeginInvoke(new Action(() => form.SecondInstance(list)));
                        }
                    }
                    catch { Thread.Sleep(200); }
                }
            }) { IsBackground = true, Name = "orca-pipe" };
            t.Start();
        }
    }
}
