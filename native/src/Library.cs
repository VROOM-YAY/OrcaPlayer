// Library scanning: turns anything dropped or opened (files, folders, playlists, addresses) into a flat play list.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace Orca
{
    public static class Library
    {
        public static readonly HashSet<string> MediaExt = new HashSet<string>(
            "3g2 3gp aac ac3 aiff alac amr ape asf avi dts dv f4v flac flv m2ts m2v m4a m4v mka mkv mov mp2 mp3 mp4 mpeg mpg mts mxf ogg oga ogv ogm opus rm rmvb ts tta vob wav webm wma wmv wv"
                .Split(' ').Select(e => "." + e));
        public static readonly HashSet<string> ListExt = new HashSet<string> { ".m3u", ".m3u8", ".pls" };

        static string Ext(string p)
        {
            try { return Path.GetExtension(p).ToLowerInvariant(); } catch { return ""; }
        }

        public static List<string> CliPaths(IEnumerable<string> args)
        {
            var list = new List<string>();
            foreach (var a in args)
            {
                if (a.StartsWith("-") || a == ".") continue;
                if (Media.IsUrl(a)) { list.Add(a); continue; }
                try
                {
                    var full = Path.GetFullPath(a);
                    if (File.Exists(full) || Directory.Exists(full)) list.Add(full);
                }
                catch { }
            }
            return list;
        }

        static void ScanFolder(string dir, List<string> output)
        {
            List<string> entries;
            try { entries = Directory.EnumerateFileSystemEntries(dir).ToList(); }
            catch { return; }
            entries.Sort((a, b) => Native.StrCmpLogicalW(Path.GetFileName(a), Path.GetFileName(b)));
            foreach (var full in entries)
            {
                bool isDir;
                try { isDir = (File.GetAttributes(full) & FileAttributes.Directory) != 0; } catch { continue; }
                if (isDir) ScanFolder(full, output);
                else if (MediaExt.Contains(Ext(full))) output.Add(full);
            }
        }

        static IEnumerable<string> ReadPlaylist(string file)
        {
            var dir = Path.GetDirectoryName(file);
            var text = File.ReadAllText(file, new UTF8Encoding(false));
            if (text.Length > 0 && text[0] == '﻿') text = text.Substring(1);
            bool isPls = Ext(file) == ".pls";
            var plsRe = new Regex(@"^File\d+=(.*)$", RegexOptions.IgnoreCase);
            var list = new List<string>();
            foreach (var raw in Regex.Split(text, "\r?\n"))
            {
                string l = raw.Trim();
                if (isPls) { var m = plsRe.Match(l); l = m.Success ? m.Groups[1].Value : null; }
                if (string.IsNullOrEmpty(l) || l.StartsWith("#")) continue;
                if (Media.IsUrl(l)) { list.Add(l); continue; }
                try { list.Add(Path.GetFullPath(Path.Combine(dir, Regex.Replace(l, @"^file:///?", "", RegexOptions.IgnoreCase)))); }
                catch { }
            }
            return list;
        }

        public static List<string> Expand(IEnumerable<string> items)
        {
            var output = new List<string>();
            foreach (var item in items)
            {
                if (item == null) continue;
                if (Media.IsUrl(item)) { output.Add(item); continue; }
                try
                {
                    if (Directory.Exists(item)) ScanFolder(item, output);
                    else if (!File.Exists(item)) continue; // skip paths that have vanished
                    else if (ListExt.Contains(Ext(item))) output.AddRange(ReadPlaylist(item));
                    else output.Add(item);
                }
                catch { }
            }
            return output;
        }
    }
}
