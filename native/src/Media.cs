// Media core: probing, playback planning, subtitles and conversion.
// Plays the role of VLC's access + demux + decode layers, using FFmpeg as the codec engine.
using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Orca
{
    public class Track
    {
        public int Index;
        public string Codec;
        public int Channels;
    }

    public class MediaInfo
    {
        public string Input;
        public bool IsUrl;
        public double Duration, StartTime;
        public bool HasVideo;
        public int VideoIndex;
        public List<Track> Audio = new List<Track>();
        public bool HasArt;
        public int ArtIndex;
        public Dictionary<string, object> Json;
    }

    public class MediaException : Exception
    {
        public MediaException(string message) : base(message) { }
    }

    public static class Media
    {
        public static string Ffmpeg, Ffprobe;

        static readonly Regex UrlRe = new Regex(@"^(https?|rtsps?|rtmps?|mms|udp|rtp|srt)://", RegexOptions.IgnoreCase);
        static readonly HashSet<string> TextSubs = new HashSet<string> { "subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text", "microdvd", "subviewer" };
        public static readonly string[] SubExt = { ".srt", ".vtt", ".ass", ".ssa", ".sub" };
        static readonly ConcurrentDictionary<string, MediaInfo> probed = new ConcurrentDictionary<string, MediaInfo>();
        static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

        public static bool IsUrl(string s) { return s != null && UrlRe.IsMatch(s); }

        public static MediaInfo Get(string input)
        {
            MediaInfo info;
            return input != null && probed.TryGetValue(input, out info) ? info : null;
        }

        static void AssertInput(string input)
        {
            if (input == null || !(IsUrl(input) || IsAbsolute(input)))
                throw new MediaException("That does not look like a file or a supported stream address.");
        }

        static bool IsAbsolute(string p)
        {
            try { return Path.IsPathRooted(p) && (p.StartsWith(@"\\") || (p.Length > 2 && p[1] == ':' && (p[2] == '\\' || p[2] == '/'))); }
            catch { return false; }
        }

        // ─── Loose JSON access with JavaScript-like conversions ───
        static Dictionary<string, object> Obj(object o, string key)
        {
            var d = o as Dictionary<string, object>;
            object v;
            return d != null && d.TryGetValue(key, out v) ? v as Dictionary<string, object> : null;
        }

        static object[] Arr(object o, string key)
        {
            var d = o as Dictionary<string, object>;
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null) return new object[0];
            var list = v as ArrayList;
            if (list != null) return list.ToArray();
            return v as object[] ?? new object[0];
        }

        static bool Has(object o, string key)
        {
            var d = o as Dictionary<string, object>;
            return d != null && d.ContainsKey(key) && d[key] != null;
        }

        static string Str(object o, string key)
        {
            var d = o as Dictionary<string, object>;
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null) return "";
            return Convert.ToString(v, Inv);
        }

        // Number(x) || 0
        static double Num(object o, string key)
        {
            var d = o as Dictionary<string, object>;
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null) return 0;
            if (v is string)
            {
                double r;
                return double.TryParse(((string)v).Trim(), NumberStyles.Float, Inv, out r) && !double.IsNaN(r) && !double.IsInfinity(r) ? r : 0;
            }
            if (v is bool) return (bool)v ? 1 : 0;
            try { return Convert.ToDouble(v, Inv); } catch { return 0; }
        }

        static string Pick(Dictionary<string, object> tags, string k)
        {
            if (tags == null) return "";
            foreach (var kv in tags) if (kv.Key.ToLowerInvariant() == k) return kv.Value == null ? "" : Convert.ToString(kv.Value, Inv);
            return "";
        }

        static double Fps(string rate)
        {
            var parts = (string.IsNullOrEmpty(rate) ? "0/1" : rate).Split('/');
            double n, d;
            if (parts.Length < 2 || !double.TryParse(parts[0], NumberStyles.Float, Inv, out n) || !double.TryParse(parts[1], NumberStyles.Float, Inv, out d) || d == 0) return 0;
            var r = n / d;
            return double.IsNaN(r) ? 0 : r;
        }

        static bool Disp(object stream, string key)
        {
            var d = Obj(stream, "disposition");
            return d != null && Num(d, key) != 0;
        }

        static readonly Regex Yuv420 = new Regex(@"^yuvj?420p$");

        static string Plan(Dictionary<string, object> info, string ext)
        {
            var v = info["video"] as Dictionary<string, object>;
            var audio = (List<object>)info["audio"];
            var a = audio.Count > 0 ? (Dictionary<string, object>)audio[0] : null;
            bool h264ok = v != null && (string)v["codec"] == "h264" && Yuv420.IsMatch((string)v["pixFmt"] ?? "");
            bool videoOk = v == null || h264ok || new[] { "vp8", "vp9", "av1" }.Contains((string)v["codec"]);
            string ac = a == null ? "" : (string)a["codec"];
            bool audioOk = a == null || new[] { "aac", "mp3", "opus", "vorbis", "flac" }.Contains(ac) || (ac.StartsWith("pcm_") && ext == ".wav");
            string f = (string)info["formatName"];
            bool containerOk = Regex.IsMatch(f, "mp4|mov") || (f.Contains("webm") && ext == ".webm") || Regex.IsMatch(f, "^(ogg|mp3|wav|flac|aac)$");
            if (!(bool)info["isUrl"] && containerOk && videoOk && audioOk) return "direct";
            return v == null || h264ok ? "remux" : "transcode";
        }

        public static async Task<Dictionary<string, object>> Probe(string input)
        {
            AssertInput(input);
            bool url = IsUrl(input);
            string raw;
            try
            {
                raw = await Proc.Run(Ffprobe, new[] { "-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", input }, 45000);
            }
            catch (RunException e)
            {
                // A start failure means ffprobe itself never ran, which says nothing about the file.
                if (e.StartFailed) throw new MediaException("OrcaPlayer could not start its media engine. Try reinstalling it, or moving it to a folder with a shorter path.");
                throw new MediaException(url ? "Could not reach that stream." : "This file is damaged or isn't a media file.");
            }
            var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            var j = ser.DeserializeObject(raw) as Dictionary<string, object> ?? new Dictionary<string, object>();
            var fmt = Obj(j, "format") ?? new Dictionary<string, object>();
            var tags = Obj(fmt, "tags");
            var streams = Arr(j, "streams");
            object art = streams.FirstOrDefault(s => Str(s, "codec_type") == "video" && Disp(s, "attached_pic"));
            object vs = streams.FirstOrDefault(s => Str(s, "codec_type") == "video" && !Disp(s, "attached_pic"));
            string ext = url ? "" : Path.GetExtension(input).ToLowerInvariant();

            double rotation = 0;
            if (vs != null)
            {
                foreach (var sd in Arr(vs, "side_data_list"))
                    if (Has(sd, "rotation")) { rotation = Num(sd, "rotation"); break; }
            }

            Func<object, int, Dictionary<string, object>> mapTrack = (s, ord) => new Dictionary<string, object>
            {
                { "index", (int)Num(s, "index") }, { "ord", ord },
                { "codec", Has(s, "codec_name") ? Str(s, "codec_name") : "unknown" },
                { "language", Pick(Obj(s, "tags"), "language") }, { "title", Pick(Obj(s, "tags"), "title") },
                { "channels", (int)Num(s, "channels") }, { "sampleRate", Num(s, "sample_rate") },
                { "isDefault", Disp(s, "default") },
            };

            var result = new MediaInfo { Input = input, IsUrl = url };
            var audio = new List<object>();
            var subs = new List<object>();
            int ai = 0, si = 0;
            foreach (var s in streams)
            {
                var type = Str(s, "codec_type");
                if (type == "audio")
                {
                    audio.Add(mapTrack(s, ai++));
                    result.Audio.Add(new Track { Index = (int)Num(s, "index"), Codec = Has(s, "codec_name") ? Str(s, "codec_name") : "unknown", Channels = (int)Num(s, "channels") });
                }
                else if (type == "subtitle")
                {
                    var t = mapTrack(s, si++);
                    t["text"] = TextSubs.Contains(Str(s, "codec_name"));
                    subs.Add(t);
                }
            }

            var chapters = new List<object>();
            foreach (var c in Arr(j, "chapters"))
                chapters.Add(new Dictionary<string, object> { { "start", Num(c, "start_time") }, { "end", Num(c, "end_time") }, { "title", Pick(Obj(c, "tags"), "title") } });

            Dictionary<string, object> video = null;
            if (vs != null)
            {
                var fieldOrder = Str(vs, "field_order");
                double fps = Fps(Str(vs, "avg_frame_rate"));
                if (fps == 0) fps = Fps(Str(vs, "r_frame_rate"));
                video = new Dictionary<string, object>
                {
                    { "index", (int)Num(vs, "index") }, { "codec", Has(vs, "codec_name") ? Str(vs, "codec_name") : null },
                    { "width", (int)Num(vs, "width") }, { "height", (int)Num(vs, "height") },
                    { "pixFmt", Has(vs, "pix_fmt") ? Str(vs, "pix_fmt") : null }, { "fps", fps }, { "rotation", rotation },
                    { "interlaced", fieldOrder != "" && fieldOrder != "progressive" && fieldOrder != "unknown" },
                };
            }

            string title = Pick(tags, "title");
            var info = new Dictionary<string, object>
            {
                { "input", input }, { "isUrl", url },
                { "name", title != "" ? title : (url ? input : Path.GetFileName(input)) },
                { "artist", Pick(tags, "artist") }, { "album", Pick(tags, "album") },
                { "duration", Num(fmt, "duration") }, { "startTime", Num(fmt, "start_time") },
                { "formatName", Str(fmt, "format_name") }, { "formatLong", Str(fmt, "format_long_name") },
                { "bitRate", Num(fmt, "bit_rate") }, { "size", Num(fmt, "size") },
                { "video", video }, { "audio", audio }, { "subs", subs }, { "chapters", chapters },
                { "hasArt", art != null }, { "artIndex", art != null ? (object)(int)Num(art, "index") : null },
                { "sidecars", url ? new List<string>() : FindSidecars(input) },
            };
            if (video == null && audio.Count == 0) throw new MediaException("This file has no sound or picture that can be played.");
            info["mode"] = Plan(info, ext);
            info["canCopyVideo"] = video != null && (string)video["codec"] == "h264" && Yuv420.IsMatch((string)video["pixFmt"] ?? "");

            result.Duration = (double)info["duration"];
            result.StartTime = (double)info["startTime"];
            result.HasVideo = video != null;
            result.VideoIndex = video != null ? (int)video["index"] : -1;
            result.HasArt = art != null;
            result.ArtIndex = art != null ? (int)Num(art, "index") : -1;
            result.Json = info;
            probed[input] = result;
            return info;
        }

        static List<string> FindSidecars(string file)
        {
            var list = new List<string>();
            try
            {
                var dir = Path.GetDirectoryName(file);
                var stem = Path.GetFileNameWithoutExtension(file).ToLowerInvariant();
                foreach (var full in Directory.GetFiles(dir))
                {
                    var n = Path.GetFileName(full);
                    if (SubExt.Contains(Path.GetExtension(n).ToLowerInvariant()) && n.ToLowerInvariant().StartsWith(stem)) list.Add(full);
                }
                list.Sort(StringComparer.Ordinal);
            }
            catch { }
            return list;
        }

        // ─── Encoder selection ───
        public class Encoder { public string Name; public string[] Args; }
        static Task<Encoder> encoderTask;
        static readonly object encoderLock = new object();

        public static Task<Encoder> GetEncoder()
        {
            lock (encoderLock)
            {
                if (encoderTask == null) encoderTask = Task.Run(() => DetectEncoder());
                return encoderTask;
            }
        }

        static Encoder DetectEncoder()
        {
            var options = new[]
            {
                new Encoder { Name = "h264_nvenc", Args = new[] { "-preset", "p2", "-rc", "vbr", "-cq", "23", "-b:v", "0" } },
                new Encoder { Name = "h264_qsv", Args = new[] { "-preset", "veryfast", "-global_quality", "23" } },
                new Encoder { Name = "h264_amf", Args = new[] { "-quality", "speed", "-rc", "cqp", "-qp_i", "23", "-qp_p", "23" } },
            };
            foreach (var o in options)
            {
                try
                {
                    Proc.Run(Ffmpeg, new[] { "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=256x256:d=0.2", "-pix_fmt", "yuv420p", "-c:v", o.Name, "-f", "null", "-" }, 8000).Wait();
                    return o;
                }
                catch { /* not available on this machine */ }
            }
            return new Encoder { Name = "libx264", Args = new[] { "-preset", "veryfast", "-crf", "21" } };
        }

        // ─── Stream arguments ───
        public static List<string> StreamArgs(MediaInfo info, System.Collections.Specialized.NameValueCollection q)
        {
            double start;
            if (!double.TryParse(q["start"] ?? "", NumberStyles.Float, Inv, out start) || double.IsNaN(start)) start = 0;
            start = Math.Max(0, start);
            string mode = q["mode"] == "remux" && string.IsNullOrEmpty(q["deint"]) ? "remux" : "transcode";
            int ord;
            if (!int.TryParse(q["audio"] ?? "", out ord)) ord = 0;
            Track audio = ord >= 0 && ord < info.Audio.Count ? info.Audio[ord] : null;
            var args = new List<string> { "-hide_banner", "-loglevel", "error", "-nostdin" };
            if (Regex.IsMatch(info.Input, "^https?:", RegexOptions.IgnoreCase)) args.AddRange(new[] { "-reconnect", "1", "-reconnect_streamed", "1" });
            if (start > 0) args.AddRange(new[] { "-ss", start.ToString("0.000", Inv) });
            args.AddRange(new[] { "-i", info.Input });
            if (info.HasVideo)
            {
                args.AddRange(new[] { "-map", "0:" + info.VideoIndex });
                if (mode == "remux") args.AddRange(new[] { "-c:v", "copy" });
                else
                {
                    var enc = GetEncoder().Result;
                    var filters = new List<string>();
                    if (!string.IsNullOrEmpty(q["deint"])) filters.Add("yadif");
                    filters.Add("scale=trunc(iw/2)*2:trunc(ih/2)*2");
                    filters.Add("format=yuv420p");
                    args.AddRange(new[] { "-vf", string.Join(",", filters), "-c:v", enc.Name });
                    args.AddRange(enc.Args);
                    args.AddRange(new[] { "-g", "48" });
                }
            }
            if (audio != null)
            {
                args.AddRange(new[] { "-map", "0:" + audio.Index });
                if (audio.Codec == "aac" && audio.Channels <= 2) args.AddRange(new[] { "-c:a", "copy" });
                else args.AddRange(new[] { "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-ar", "48000" });
            }
            args.AddRange(new[] { "-sn", "-dn", "-max_muxing_queue_size", "4096", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "1000000", "-f", "mp4", "pipe:1" });
            return args;
        }

        public static List<string> ArtArgs(MediaInfo info)
        {
            return new List<string> { "-hide_banner", "-loglevel", "error", "-nostdin", "-i", info.Input, "-map", "0:" + info.ArtIndex, "-frames:v", "1", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1" };
        }

        // Remuxed video can only start on a keyframe, so seeking has to land on one to keep the clock exact.
        public static async Task<double> SeekPoint(string input, double t)
        {
            var info = Get(input);
            if (info == null || !info.HasVideo || t <= 0) return Math.Max(0, t);
            double abs = t + info.StartTime;
            foreach (var windowSize in new[] { 20, 120 })
            {
                double from = Math.Max(0, abs - windowSize);
                string output;
                try
                {
                    output = await Proc.Run(Ffprobe, new[] { "-v", "error", "-select_streams", info.VideoIndex.ToString(Inv), "-skip_frame", "nokey", "-show_entries", "frame=best_effort_timestamp_time", "-of", "csv=p=0", "-read_intervals", from.ToString("R", Inv) + "%" + (abs + 0.05).ToString("R", Inv), input }, 15000);
                }
                catch { output = ""; }
                double last = double.NaN;
                foreach (var line in Regex.Split(output, "\r?\n"))
                {
                    double n;
                    if (double.TryParse(LeadingNumber(line), NumberStyles.Float, Inv, out n) && n <= abs + 0.01) last = n;
                }
                if (!double.IsNaN(last)) return Math.Max(0, last - info.StartTime);
            }
            return 0;
        }

        // parseFloat: the longest numeric prefix.
        static string LeadingNumber(string s)
        {
            var m = Regex.Match(s.Trim(), @"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?");
            return m.Success ? m.Value : "";
        }

        // ─── Subtitles: every source is normalised to SRT text, so the player only needs one parser ───
        public static Task<string> SubtitleFile(string file)
        {
            var bytes = File.ReadAllBytes(file);
            bool utf8 = true;
            try { new UTF8Encoding(false, true).GetString(bytes); } catch { utf8 = false; }
            var args = new List<string> { "-hide_banner", "-loglevel", "error", "-nostdin" };
            if (!utf8) args.AddRange(new[] { "-sub_charenc", "CP1252" });
            args.AddRange(new[] { "-i", file, "-map", "0:s:0", "-f", "srt", "pipe:1" });
            return Proc.Run(Ffmpeg, args, 30000);
        }

        public static Task<string> SubtitleEmbedded(string input, int index)
        {
            AssertInput(input);
            return Proc.Run(Ffmpeg, new[] { "-hide_banner", "-loglevel", "error", "-nostdin", "-i", input, "-map", "0:" + index, "-f", "srt", "pipe:1" }, 180000);
        }

        // ─── Conversion ───
        static readonly Dictionary<string, string[]> Presets = new Dictionary<string, string[]>
        {
            { "mp4", new[] { "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart" } },
            { "mp3", new[] { "-vn", "-c:a", "libmp3lame", "-q:a", "2" } },
            { "flac", new[] { "-vn", "-c:a", "flac" } },
        };

        static Process converting;
        static bool cancelled;

        public static Task<string> ConvertFile(string input, string output, string preset, Action<double> onProgress)
        {
            AssertInput(input);
            if (converting != null) throw new MediaException("A conversion is already running.");
            if (!Presets.ContainsKey(preset)) throw new MediaException("Unknown conversion preset.");
            var info = Get(input);
            double total = info != null ? info.Duration : 0;
            var args = new List<string> { "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", input };
            args.AddRange(Presets[preset]);
            args.AddRange(new[] { "-progress", "pipe:1", "-nostats", output });
            var tcs = new TaskCompletionSource<string>();
            Process ff;
            try { ff = Proc.Start(Ffmpeg, args, true, true); }
            catch (RunException e) { tcs.SetException(new MediaException(e.Message)); return tcs.Task; }
            converting = ff;
            cancelled = false;
            var errors = new StringBuilder();
            var progressRe = new Regex(@"out_time_us=(\d+)");
            ff.ErrorDataReceived += (s, e) =>
            {
                if (e.Data == null) return;
                lock (errors) { errors.Append(e.Data).Append('\n'); if (errors.Length > 1000) errors.Remove(0, errors.Length - 1000); }
            };
            ff.OutputDataReceived += (s, e) =>
            {
                if (e.Data == null) return;
                var m = progressRe.Match(e.Data);
                if (m.Success && total > 0) onProgress(Math.Min(1, double.Parse(m.Groups[1].Value, Inv) / 1e6 / total));
            };
            ff.BeginOutputReadLine();
            ff.BeginErrorReadLine();
            Task.Run(() =>
            {
                ff.WaitForExit();
                converting = null;
                if (ff.ExitCode == 0 && !cancelled) { tcs.SetResult(output); return; }
                if (cancelled) { try { File.Delete(output); } catch { } }
                string text;
                lock (errors) text = errors.ToString().Trim();
                tcs.SetException(new MediaException(cancelled ? "Conversion cancelled." : (text != "" ? text : "Conversion failed.")));
            });
            return tcs.Task;
        }

        public static void CancelConvert()
        {
            var ff = converting;
            if (ff != null) { cancelled = true; Proc.Kill(ff); }
        }
    }
}
