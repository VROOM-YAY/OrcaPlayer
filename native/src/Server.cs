// The local stream server: serves the interface, plays files directly with range requests,
// and pipes FFmpeg remux/transcode output to the player. Bound to 127.0.0.1 only.
using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web;

namespace Orca
{
    public static class Server
    {
        public static int Port;
        public static string Token;
        public static string UiDir;
        static TcpListener listener;

        static readonly Dictionary<string, string> Mime = new Dictionary<string, string>
        {
            { ".mp4", "video/mp4" }, { ".m4v", "video/mp4" }, { ".mov", "video/mp4" }, { ".m4a", "audio/mp4" }, { ".webm", "video/webm" },
            { ".ogg", "audio/ogg" }, { ".oga", "audio/ogg" }, { ".ogv", "video/ogg" }, { ".opus", "audio/ogg" }, { ".mp3", "audio/mpeg" },
            { ".wav", "audio/wav" }, { ".flac", "audio/flac" }, { ".aac", "audio/aac" },
        };

        static readonly Dictionary<string, string> UiMime = new Dictionary<string, string>
        {
            { ".html", "text/html; charset=utf-8" }, { ".js", "text/javascript; charset=utf-8" }, { ".css", "text/css; charset=utf-8" },
            { ".png", "image/png" }, { ".svg", "image/svg+xml" }, { ".json", "application/json" }, { ".ico", "image/x-icon" },
            { ".woff2", "font/woff2" }, { ".jpg", "image/jpeg" },
        };

        public static string Base { get { return "http://127.0.0.1:" + Port; } }

        public static void Start(string uiDir)
        {
            UiDir = Path.GetFullPath(uiDir);
            var bytes = new byte[24];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            Token = BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
            listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start(64);
            Port = ((IPEndPoint)listener.LocalEndpoint).Port;
            var t = new Thread(AcceptLoop) { IsBackground = true, Name = "orca-http" };
            t.Start();
        }

        static void AcceptLoop()
        {
            while (true)
            {
                TcpClient client;
                try { client = listener.AcceptTcpClient(); }
                catch { return; }
                ThreadPool.QueueUserWorkItem(_ => Handle(client));
            }
        }

        class Request
        {
            public string Method, Path;
            public NameValueCollection Query;
            public Dictionary<string, string> Headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        }

        static Request Read(Stream s)
        {
            var buf = new List<byte>(1024);
            int b, state = 0;
            while ((b = s.ReadByte()) >= 0)
            {
                buf.Add((byte)b);
                if (buf.Count > 65536) return null;
                state = (b == '\r' && (state == 0 || state == 2)) ? state + 1 : (b == '\n' && (state == 1 || state == 3)) ? state + 1 : 0;
                if (state == 4) break;
            }
            if (state != 4) return null;
            var lines = Encoding.ASCII.GetString(buf.ToArray()).Split(new[] { "\r\n" }, StringSplitOptions.None);
            var first = lines[0].Split(' ');
            if (first.Length < 2) return null;
            var req = new Request { Method = first[0].ToUpperInvariant() };
            var target = first[1];
            int qi = target.IndexOf('?');
            req.Path = Uri.UnescapeDataString(qi >= 0 ? target.Substring(0, qi) : target);
            req.Query = HttpUtility.ParseQueryString(qi >= 0 ? target.Substring(qi + 1) : "", Encoding.UTF8);
            for (int i = 1; i < lines.Length; i++)
            {
                int c = lines[i].IndexOf(':');
                if (c > 0) req.Headers[lines[i].Substring(0, c).Trim()] = lines[i].Substring(c + 1).Trim();
            }
            return req;
        }

        static void Head(Stream s, int status, string reason, Dictionary<string, string> headers)
        {
            var sb = new StringBuilder();
            sb.Append("HTTP/1.1 ").Append(status).Append(' ').Append(reason).Append("\r\n");
            sb.Append("Access-Control-Allow-Origin: *\r\nConnection: close\r\n");
            if (headers != null) foreach (var kv in headers) sb.Append(kv.Key).Append(": ").Append(kv.Value).Append("\r\n");
            sb.Append("\r\n");
            var bytes = Encoding.UTF8.GetBytes(sb.ToString());
            s.Write(bytes, 0, bytes.Length);
        }

        static void Simple(Stream s, int status, string reason, string body)
        {
            var bytes = Encoding.UTF8.GetBytes(body ?? "");
            Head(s, status, reason, new Dictionary<string, string> { { "Content-Type", "text/plain; charset=utf-8" }, { "Content-Length", bytes.Length.ToString() } });
            s.Write(bytes, 0, bytes.Length);
        }

        static void Handle(TcpClient client)
        {
            using (client)
            {
                try
                {
                    client.NoDelay = true;
                    var s = client.GetStream();
                    var req = Read(s);
                    if (req == null) return;
                    if (req.Path.StartsWith("/ui/")) { ServeUi(s, req); return; }
                    if (req.Path == "/favicon.ico") { ServeFile(s, req, Path.Combine(UiDir, "assets", "orca.png"), UiMime); return; }
                    var info = Media.Get(req.Query["input"]);
                    if (req.Query["t"] != Token || info == null) { Simple(s, 403, "Forbidden", ""); return; }
                    try
                    {
                        if (req.Path == "/file" && !info.IsUrl) { ServeFile(s, req, info.Input, Mime); return; }
                        if (req.Path == "/stream") { Pipe(s, Media.StreamArgs(info, req.Query), "video/mp4"); return; }
                        if (req.Path == "/art" && info.HasArt) { Pipe(s, Media.ArtArgs(info), "image/jpeg"); return; }
                        Simple(s, 404, "Not Found", "");
                    }
                    catch (IOException) { throw; }
                    catch (Exception e) { Simple(s, 500, "Internal Server Error", e.Message); }
                }
                catch { /* the player hung up */ }
            }
        }

        static void ServeUi(Stream s, Request req)
        {
            string rel = req.Path.Substring(4);
            if (rel == "") rel = "index.html";
            string full;
            try { full = Path.GetFullPath(Path.Combine(UiDir, rel.Replace('/', '\\'))); }
            catch { Simple(s, 404, "Not Found", ""); return; }
            if (!full.StartsWith(UiDir + "\\", StringComparison.OrdinalIgnoreCase)) { Simple(s, 404, "Not Found", ""); return; }
            ServeFile(s, req, full, UiMime);
        }

        static readonly Regex RangeRe = new Regex(@"bytes=(\d*)-(\d*)");

        static void ServeFile(Stream s, Request req, string file, Dictionary<string, string> types)
        {
            var fi = new FileInfo(file);
            if (!fi.Exists) { Simple(s, 404, "Not Found", ""); return; }
            string type;
            if (!types.TryGetValue(fi.Extension.ToLowerInvariant(), out type)) type = "application/octet-stream";
            long size = fi.Length, start = 0, end = size - 1;
            string range;
            req.Headers.TryGetValue("Range", out range);
            var m = RangeRe.Match(range ?? "");
            if (m.Success)
            {
                if (m.Groups[1].Value != "") start = long.Parse(m.Groups[1].Value);
                if (m.Groups[2].Value != "") end = Math.Min(long.Parse(m.Groups[2].Value), end);
                if (m.Groups[1].Value == "" && m.Groups[2].Value != "") { start = Math.Max(0, size - long.Parse(m.Groups[2].Value)); end = size - 1; }
                if (start > end)
                {
                    Head(s, 416, "Range Not Satisfiable", new Dictionary<string, string> { { "Content-Range", "bytes */" + size }, { "Content-Length", "0" } });
                    return;
                }
            }
            var headers = new Dictionary<string, string>
            {
                { "Content-Type", type }, { "Accept-Ranges", "bytes" }, { "Content-Length", (end - start + 1).ToString() },
                { "Cache-Control", "no-store" },
            };
            if (m.Success) headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
            Head(s, m.Success ? 206 : 200, m.Success ? "Partial Content" : "OK", headers);
            if (req.Method == "HEAD") return;
            using (var fs = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1 << 16))
            {
                fs.Seek(start, SeekOrigin.Begin);
                var buf = new byte[1 << 16];
                long left = end - start + 1;
                while (left > 0)
                {
                    int n = fs.Read(buf, 0, (int)Math.Min(buf.Length, left));
                    if (n <= 0) break;
                    s.Write(buf, 0, n);
                    left -= n;
                }
            }
        }

        static void Pipe(Stream s, List<string> args, string type)
        {
            Process ff = Proc.Start(Media.Ffmpeg, args, true, true);
            var errors = new StringBuilder();
            ff.ErrorDataReceived += (o, e) => { if (e.Data != null) lock (errors) { errors.Append(e.Data).Append('\n'); if (errors.Length > 2000) errors.Remove(0, errors.Length - 2000); } };
            ff.BeginErrorReadLine();
            try
            {
                Head(s, 200, "OK", new Dictionary<string, string> { { "Content-Type", type }, { "Cache-Control", "no-store" } });
                var src = ff.StandardOutput.BaseStream;
                var buf = new byte[1 << 16];
                int n;
                while ((n = src.Read(buf, 0, buf.Length)) > 0) s.Write(buf, 0, n);
                ff.WaitForExit(5000);
                if (ff.HasExited && ff.ExitCode != 0)
                {
                    lock (errors) if (errors.Length > 0) Console.Error.WriteLine("[ffmpeg] " + errors.ToString().Trim());
                }
            }
            finally { Proc.Kill(ff); ff.Dispose(); }
        }
    }
}
