// Child process helpers: Windows argument quoting, run-and-collect, and a job object so every
// FFmpeg we start dies with the app instead of lingering after a crash or forced close.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

namespace Orca
{
    public class RunException : Exception
    {
        public readonly bool StartFailed;
        public readonly string Stderr;
        public RunException(string message, bool startFailed, string stderr) : base(message)
        {
            StartFailed = startFailed;
            Stderr = stderr ?? "";
        }
    }

    public static class Proc
    {
        static IntPtr job = IntPtr.Zero;

        public static void InitJob()
        {
            job = Native.CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return;
            var info = new Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            int len = Marshal.SizeOf(typeof(Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(len);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                Native.SetInformationJobObject(job, 9, ptr, (uint)len); // JobObjectExtendedLimitInformation
            }
            finally { Marshal.FreeHGlobal(ptr); }
        }

        public static string Quote(string a)
        {
            if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return a;
            var sb = new StringBuilder("\"");
            int slashes = 0;
            foreach (char c in a)
            {
                if (c == '\\') { slashes++; continue; }
                if (c == '"') { sb.Append('\\', slashes * 2 + 1); sb.Append('"'); }
                else { sb.Append('\\', slashes); sb.Append(c); }
                slashes = 0;
            }
            sb.Append('\\', slashes * 2);
            sb.Append('"');
            return sb.ToString();
        }

        public static string Join(IEnumerable<string> args)
        {
            var parts = new List<string>();
            foreach (var a in args) parts.Add(Quote(a));
            return string.Join(" ", parts);
        }

        public static Process Start(string bin, IList<string> args, bool stdout, bool stderr)
        {
            var psi = new ProcessStartInfo(bin, Join(args))
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = stdout,
                RedirectStandardError = stderr,
                RedirectStandardInput = false,
            };
            if (stdout) psi.StandardOutputEncoding = new UTF8Encoding(false);
            if (stderr) psi.StandardErrorEncoding = new UTF8Encoding(false);
            Process p;
            try { p = Process.Start(psi); }
            catch (Win32Exception e) { throw new RunException(e.Message, true, ""); }
            catch (FileNotFoundException e) { throw new RunException(e.Message, true, ""); }
            if (job != IntPtr.Zero)
            {
                try { Native.AssignProcessToJobObject(job, p.Handle); } catch { /* already exited */ }
            }
            return p;
        }

        public static void Kill(Process p)
        {
            try { if (!p.HasExited) p.Kill(); } catch { /* gone already */ }
        }

        // Runs a program to completion and returns its standard output (UTF-8).
        public static Task<string> Run(string bin, IList<string> args, int timeoutMs)
        {
            return Task.Run(() =>
            {
                var p = Start(bin, args, true, true);
                var outTask = p.StandardOutput.ReadToEndAsync();
                var errTask = p.StandardError.ReadToEndAsync();
                bool done = p.WaitForExit(timeoutMs);
                if (!done) { Kill(p); p.WaitForExit(2000); }
                string output = "", errors = "";
                try { output = outTask.Result; } catch { }
                try { errors = errTask.Result; } catch { }
                if (!done) throw new RunException("Timed out.", false, errors);
                if (p.ExitCode != 0) throw new RunException("Exited with code " + p.ExitCode, false, errors);
                return output;
            });
        }
    }
}
