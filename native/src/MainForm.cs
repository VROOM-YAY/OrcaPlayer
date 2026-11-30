// Application shell: a frameless window hosting the interface in WebView2, plus the bridge
// that the page calls through window.orca (see Bridge.js).
using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Orca
{
    public class MainForm : Form
    {
        readonly WebView2 web = new WebView2();
        readonly JavaScriptSerializer ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 512 };
        bool fullscreen, ready;
        Rectangle savedBounds;
        FormWindowState savedState;
        Rectangle? miniRestore;
        bool miniWasMaximized;
        bool awake;
        string lastState = "";

        public MainForm()
        {
            Text = "OrcaPlayer";
            BackColor = Color.Black;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.Sizable;
            AutoScaleMode = AutoScaleMode.None;
            try
            {
                using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("orca.ico"))
                    if (s != null) Icon = new Icon(s);
            }
            catch { }
            web.Dock = DockStyle.Fill;
            web.DefaultBackgroundColor = Color.Black;
            Controls.Add(web);
        }

        float Scale1 { get { return DeviceDpi / 96f; } }
        int Px(double dip) { return (int)Math.Round(dip * Scale1); }

        // Distance from the window edge to the visible area (the invisible resize borders).
        int FrameX { get { return Math.Max(0, (Width - ClientSize.Width) / 2); } }
        int FrameBottom { get { return Math.Max(0, Height - ClientSize.Height); } }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int on = 1;
            Native.DwmSetWindowAttribute(Handle, 20, ref on, 4); // DWMWA_USE_IMMERSIVE_DARK_MODE
            int border = 0x000C0C0C;
            Native.DwmSetWindowAttribute(Handle, 34, ref border, 4); // DWMWA_BORDER_COLOR
            Native.SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0020); // SWP_FRAMECHANGED
        }

        protected override async void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            int fx = FrameX, fb = FrameBottom;
            var area = Screen.FromPoint(Cursor.Position).WorkingArea;
            int w = Math.Min(Px(1180) + 2 * fx, area.Width + 2 * fx), h = Math.Min(Px(720) + fb, area.Height + fb);
            Bounds = new Rectangle(area.X + (area.Width - w) / 2, area.Y + (area.Height - h + fb) / 2, w, h);
            MinimumSize = new Size(Px(400) + 2 * fx, Px(240) + fb);
            // Opens maximized; the centred size above is what Restore goes back to.
            WindowState = FormWindowState.Maximized;
            await InitWebView();
        }

        async Task InitWebView()
        {
            var argsList = "--autoplay-policy=no-user-gesture-required --disable-features=msSmartScreenProtection";
            if (!string.IsNullOrEmpty(Program.DebugPort)) argsList += " --remote-debugging-port=" + Program.DebugPort;
            var opts = new CoreWebView2EnvironmentOptions(argsList);
            var env = await CoreWebView2Environment.CreateAsync(null, Program.WebViewData, opts);
            await web.EnsureCoreWebView2Async(env);
            var core = web.CoreWebView2;
            var st = core.Settings;
            bool debugging = !string.IsNullOrEmpty(Program.DebugPort) || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("ORCA_DEVTOOLS"));
            st.AreDevToolsEnabled = debugging;
            st.AreDefaultContextMenusEnabled = false;
            st.AreBrowserAcceleratorKeysEnabled = debugging;
            st.IsStatusBarEnabled = false;
            st.IsZoomControlEnabled = false;
            st.IsPinchZoomEnabled = false;
            st.IsSwipeNavigationEnabled = false;
            st.IsGeneralAutofillEnabled = false;
            st.IsPasswordAutosaveEnabled = false;
            st.IsNonClientRegionSupportEnabled = true; // CSS app-region: drag
            core.NewWindowRequested += (s, ev) => { ev.Handled = true; };
            core.NavigationStarting += (s, ev) =>
            {
                if (!ev.Uri.StartsWith(Server.Base + "/ui/")) ev.Cancel = true;
            };
            core.WebMessageReceived += OnMessage;
            // The window is maximized before the page exists; tell the page once it has loaded,
            // so the caption shows Restore from the start.
            core.NavigationCompleted += (s, ev) => { lastState = ""; SendWindowState(); };
            core.DocumentTitleChanged += (s, ev) => { };
            await core.AddScriptToExecuteOnDocumentCreatedAsync(BridgeScript());
            core.Navigate(Server.Base + "/ui/index.html");
            ready = true;
        }

        static string BridgeScript()
        {
            using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("Bridge.js"))
            using (var r = new StreamReader(s, Encoding.UTF8)) return r.ReadToEnd();
        }

        // ─── Frameless window that keeps native resizing, snapping and shadows ───
        const int WM_NCCALCSIZE = 0x0083;

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero && FormBorderStyle != FormBorderStyle.None)
            {
                var before = (Native.RECT)Marshal.PtrToStructure(m.LParam, typeof(Native.RECT));
                base.WndProc(ref m);
                var after = (Native.RECT)Marshal.PtrToStructure(m.LParam, typeof(Native.RECT));
                // Drop the caption; keep the side and bottom borders that Windows uses for resizing.
                // A maximized window hangs its frame off the screen edges, so then the top border is
                // dropped too and the page starts exactly at the top of the screen. IsZoomed, not
                // WindowState: WinForms only updates WindowState after this message, so the first
                // maximize would otherwise push the top of the page (and its caption buttons) off screen.
                after.Top = before.Top + (Native.IsZoomed(Handle) ? after.Left - before.Left : 0);
                Marshal.StructureToPtr(after, m.LParam, false);
                m.Result = IntPtr.Zero;
                return;
            }
            base.WndProc(ref m);
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            SendWindowState();
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            if (awake) Native.SetThreadExecutionState(Native.ES_CONTINUOUS);
            base.OnFormClosed(e);
        }

        void SendWindowState()
        {
            if (!ready || web.CoreWebView2 == null) return;
            var json = ser.Serialize(new Dictionary<string, object> { { "maximized", WindowState == FormWindowState.Maximized && !fullscreen }, { "fullscreen", fullscreen }, { "onTop", TopMost } });
            if (json == lastState) return;
            lastState = json;
            Emit("window-state", json);
        }

        void Emit(string name, string payloadJson)
        {
            if (web.CoreWebView2 == null) return;
            web.CoreWebView2.PostWebMessageAsJson("{\"event\":" + ser.Serialize(name) + ",\"payload\":" + payloadJson + "}");
        }

        void SetFullScreen(bool on)
        {
            if (on == fullscreen) return;
            if (on)
            {
                savedState = WindowState;
                if (WindowState != FormWindowState.Normal) WindowState = FormWindowState.Normal;
                savedBounds = Bounds;
                fullscreen = true;
                FormBorderStyle = FormBorderStyle.None;
                Bounds = Screen.FromHandle(Handle).Bounds;
            }
            else
            {
                fullscreen = false;
                FormBorderStyle = FormBorderStyle.Sizable;
                Bounds = savedBounds;
                if (savedState == FormWindowState.Maximized) WindowState = FormWindowState.Maximized;
            }
            SendWindowState();
        }

        public void SecondInstance(List<string> paths)
        {
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            Native.SetForegroundWindow(Handle);
            var items = Library.Expand(paths);
            if (items.Count > 0) Emit("open-paths", ser.Serialize(items));
        }

        // ─── Bridge ───
        void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!e.Source.StartsWith(Server.Base + "/ui/")) return;
            string json = e.WebMessageAsJson;
            var files = new List<string>();
            try
            {
                var extra = e.AdditionalObjects;
                if (extra != null)
                    foreach (var o in extra) { var f = o as CoreWebView2File; if (f != null) files.Add(f.Path); }
            }
            catch { }
            BeginInvoke(new Action(() => Dispatch(json, files)));
        }

        async void Dispatch(string json, List<string> files)
        {
            var msg = ser.DeserializeObject(json) as Dictionary<string, object>;
            if (msg == null || !msg.ContainsKey("id")) return;
            object id = msg["id"];
            string name = msg.ContainsKey("name") ? msg["name"] as string : null;
            object[] args = msg.ContainsKey("args") && msg["args"] is object[] ? (object[])msg["args"] : new object[0];
            string reply;
            try
            {
                string result = await Call(name, args, files);
                reply = "{\"id\":" + ser.Serialize(id) + ",\"ok\":true,\"result\":" + (result ?? "null") + "}";
            }
            catch (Exception ex)
            {
                while (ex is AggregateException && ex.InnerException != null) ex = ex.InnerException;
                reply = "{\"id\":" + ser.Serialize(id) + ",\"ok\":false,\"error\":" + ser.Serialize(ex.Message) + "}";
            }
            if (web.CoreWebView2 != null && !IsDisposed) web.CoreWebView2.PostWebMessageAsJson(reply);
        }

        static string S(object[] a, int i) { return a.Length > i ? a[i] as string : null; }
        static double N(object[] a, int i) { return a.Length > i && a[i] != null && !(a[i] is string) ? Convert.ToDouble(a[i], CultureInfo.InvariantCulture) : 0; }
        static bool Given(object[] a, int i) { return a.Length > i && a[i] != null; }
        static bool B(object[] a, int i) { return a.Length > i && a[i] is bool && (bool)a[i]; }

        static List<string> Strings(object[] a, int i)
        {
            var list = new List<string>();
            if (a.Length > i && a[i] is IEnumerable && !(a[i] is string))
                foreach (var o in (IEnumerable)a[i]) if (o is string) list.Add((string)o);
            return list;
        }

        string J(object o) { return ser.Serialize(o); }

        string StateFile { get { return Path.Combine(Program.UserData, "orca-state.json"); } }

        static readonly string MediaFilter = "Media|" + string.Join(";", Library.MediaExt.Concat(Library.ListExt).Select(x => "*" + x)) + "|All files|*.*";

        async Task<string> Call(string name, object[] a, List<string> files)
        {
            switch (name)
            {
                case "server": return J(new Dictionary<string, object> { { "base", Server.Base }, { "token", Server.Token } });
                case "encoder": return J((await Media.GetEncoder()).Name);
                case "state:get":
                    try
                    {
                        var text = File.ReadAllText(StateFile, Encoding.UTF8);
                        ser.DeserializeObject(text);
                        return text;
                    }
                    catch { return "null"; }
                case "state:set":
                {
                    var text = J(a.Length > 0 ? a[0] : null);
                    await Task.Run(() => File.WriteAllText(StateFile, text, new UTF8Encoding(false)));
                    return null;
                }
                case "startup-paths":
                {
                    var items = Program.StartupPaths.ToList();
                    Program.StartupPaths.Clear();
                    return J(await Task.Run(() => Library.Expand(items)));
                }
                case "expand":
                {
                    var items = Strings(a, 0);
                    return J(await Task.Run(() => Library.Expand(items)));
                }
                case "paths": return J(files);
                case "probe": return J(await Media.Probe(S(a, 0)));
                case "seek-point": return J(await Media.SeekPoint(S(a, 0), N(a, 1)));
                case "subs:file": { var f = S(a, 0); return J(await Task.Run(() => Media.SubtitleFile(f))); }
                case "subs:embedded": return J(await Media.SubtitleEmbedded(S(a, 0), (int)N(a, 1)));

                case "open:files":
                    using (var d = new OpenFileDialog { Title = "Choose what to play", Multiselect = true, Filter = MediaFilter })
                    {
                        if (d.ShowDialog(this) != DialogResult.OK) return J(new string[0]);
                        var picked = d.FileNames.ToList();
                        return J(await Task.Run(() => Library.Expand(picked)));
                    }
                case "open:folder":
                {
                    var dir = Native.PickFolder(Handle, "Choose a folder");
                    if (dir == null) return J(new string[0]);
                    return J(await Task.Run(() => Library.Expand(new[] { dir })));
                }
                case "open:subtitle":
                    using (var d = new OpenFileDialog { Title = "Choose a subtitle file", Filter = "Subtitles|" + string.Join(";", Media.SubExt.Select(x => "*" + x)) })
                        return d.ShowDialog(this) == DialogResult.OK ? J(d.FileName) : null;

                case "playlist:save":
                {
                    var items = Strings(a, 0);
                    using (var d = new SaveFileDialog { Title = "Save queue", FileName = "My queue.m3u8", Filter = "Playlist|*.m3u8", DefaultExt = "m3u8", AddExtension = true })
                    {
                        if (d.ShowDialog(this) != DialogResult.OK) return null;
                        var path = d.FileName;
                        await Task.Run(() => File.WriteAllText(path, "#EXTM3U\n" + string.Join("\n", items) + "\n", new UTF8Encoding(false)));
                        return J(path);
                    }
                }
                case "snapshot":
                {
                    var dataUrl = S(a, 0) ?? "";
                    var title = S(a, 1) ?? "snapshot";
                    var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyPictures), "OrcaPlayer");
                    var safe = Regex.Replace(title, "[<>:\"/\\\\|?*\\x00-\\x1f]", "_");
                    if (safe.Length > 80) safe = safe.Substring(0, 80);
                    var stamp = DateTime.UtcNow.ToString("yyyy-MM-ddTHH-mm-ss-fffZ", CultureInfo.InvariantCulture);
                    var file = Path.Combine(dir, safe + " " + stamp + ".png");
                    var comma = dataUrl.IndexOf(',');
                    var bytes = Convert.FromBase64String(comma >= 0 ? dataUrl.Substring(comma + 1) : dataUrl);
                    await Task.Run(() => { Directory.CreateDirectory(dir); File.WriteAllBytes(file, bytes); });
                    return J(file);
                }
                case "reveal":
                {
                    var f = S(a, 0);
                    if (!string.IsNullOrEmpty(f)) System.Diagnostics.Process.Start("explorer.exe", "/select," + Proc.Quote(f));
                    return null;
                }
                case "convert:start":
                {
                    var input = S(a, 0);
                    var preset = S(a, 1) ?? "mp4";
                    string stem = Media.IsUrl(input) ? "stream" : Path.GetFileNameWithoutExtension(input);
                    using (var d = new SaveFileDialog { Title = "Save converted file", FileName = stem + " (converted)." + preset, Filter = preset.ToUpperInvariant() + "|*." + preset, DefaultExt = preset, AddExtension = true })
                    {
                        if (d.ShowDialog(this) != DialogResult.OK) return null;
                        var output = d.FileName;
                        var result = await Media.ConvertFile(input, output, preset, p => BeginInvoke(new Action(() => Emit("convert:progress", J(p)))));
                        return J(result);
                    }
                }
                case "convert:cancel": Media.CancelConvert(); return null;
                case "test:convert": // conversion without the save dialog, for the test suite only
                    if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("ORCA_TEST"))) break;
                    return J(await Media.ConvertFile(S(a, 0), S(a, 1), S(a, 2), p => BeginInvoke(new Action(() => Emit("convert:progress", J(p))))));

                case "win:minimize": WindowState = FormWindowState.Minimized; return null;
                case "win:maximize":
                    if (fullscreen) return null;
                    WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                    return null;
                case "win:close": Close(); return null;
                case "win:fullscreen": SetFullScreen(Given(a, 0) ? B(a, 0) : !fullscreen); return null;
                case "win:ontop": TopMost = B(a, 0); SendWindowState(); return J(TopMost);
                case "win:title": Text = S(a, 0) ?? "OrcaPlayer"; return null;
                case "win:mini":
                    if (B(a, 0))
                    {
                        if (fullscreen) SetFullScreen(false);
                        if (miniRestore == null) miniWasMaximized = WindowState == FormWindowState.Maximized;
                        if (WindowState != FormWindowState.Normal) WindowState = FormWindowState.Normal;
                        if (miniRestore == null) miniRestore = Bounds;
                        TopMost = true;
                        Bounds = new Rectangle(miniRestore.Value.X, miniRestore.Value.Y, Px(480) + 2 * FrameX, Px(270) + FrameBottom);
                    }
                    else if (miniRestore != null)
                    {
                        TopMost = false;
                        Bounds = miniRestore.Value;
                        miniRestore = null;
                        if (miniWasMaximized) WindowState = FormWindowState.Maximized; // back to how it was
                        miniWasMaximized = false;
                    }
                    SendWindowState();
                    return null;
                case "win:bounds": // used by the tests
                    return J(new Dictionary<string, object>
                    {
                        { "width", (int)Math.Round(ClientSize.Width / Scale1) }, { "height", (int)Math.Round(ClientSize.Height / Scale1) },
                        { "x", Left + FrameX }, { "y", Top }, { "top", TopMost },
                    });
                case "awake":
                {
                    bool on = B(a, 0);
                    if (on && !awake) Native.SetThreadExecutionState(Native.ES_CONTINUOUS | Native.ES_DISPLAY_REQUIRED | Native.ES_SYSTEM_REQUIRED);
                    if (!on && awake) Native.SetThreadExecutionState(Native.ES_CONTINUOUS);
                    awake = on;
                    return null;
                }
            }
            throw new InvalidOperationException("Unknown request: " + name);
        }
    }
}
