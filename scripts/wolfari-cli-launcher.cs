// .NET Framework console executable. No shell, command string evaluation or PS profile.
// Compiled only from a reviewed checkout by install-wolfari.ps1.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class WolfariLauncher {
    // Replaced with Base64 at compile time. No addresses, tokens or SSH keys.
    const string Settings = "__WOLFARI_SETTINGS__";
    static readonly string[] Config = Encoding.UTF8.GetString(Convert.FromBase64String(Settings)).Split('\n');
    static readonly string Root = Config[0], Commit = Config[1], Local = Config[2], Node = Config[3], Git = Config[4];
    static readonly string[] Tools = Config.Skip(3).Take(5).ToArray();
    static readonly string SystemDir = Environment.SystemDirectory;
    static readonly string Windows = Path.GetDirectoryName(SystemDir);

    [StructLayout(LayoutKind.Sequential)]
    struct FileInfoNative {
        public uint attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME creation, access, write;
        public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfoNative info);

    static void Require(bool ok) {
        if (!ok) throw new InvalidOperationException();
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern uint QueryDosDevice(string name, StringBuilder target, int length);

    static void Trusted(string path) {
        var target = new StringBuilder(1024);
        Require(QueryDosDevice(path.Substring(0,2), target, target.Capacity) != 0 &&
            target.ToString().StartsWith(@"\Device\HarddiskVolume", StringComparison.OrdinalIgnoreCase) &&
            !path.Split('\\').Contains("Wolfari-Deploy", StringComparer.OrdinalIgnoreCase));
        Require(Regex.IsMatch(path, @"^[A-Za-z]:\\") && !path.Contains("~") &&
            Path.GetFullPath(path) == path && new DriveInfo(path.Substring(0, 3)).DriveType == DriveType.Fixed);
        string p = Path.GetPathRoot(path);
        foreach (string part in path.Substring(3).Split('\\')) {
            p = Path.Combine(p, part);
            Require((File.GetAttributes(p) & FileAttributes.ReparsePoint) == 0);
        }
    }

    static string ReadSingleFile(string path) {
        Trusted(path);
        using (FileStream file = File.OpenRead(path)) {
            FileInfoNative info;
            Require(GetFileInformationByHandle(file.SafeFileHandle, out info) && info.links == 1 && file.Length <= 4096);
            using (var reader = new StreamReader(file)) return reader.ReadToEnd();
        }
    }

    static ProcessStartInfo StartInfo(string exe, string arguments) {
        var start = new ProcessStartInfo(exe, arguments) { WorkingDirectory = Root, UseShellExecute = false };
        var env = start.EnvironmentVariables;
        env.Clear();
        foreach (string name in new [] { "USERPROFILE","APPDATA","HOME","HOMEDRIVE","HOMEPATH","USERNAME",
                                        "USERDOMAIN","PROGRAMDATA","ProgramFiles","ProgramFiles(x86)","SSH_AUTH_SOCK" }) {
            string value = Environment.GetEnvironmentVariable(name);
            if (!String.IsNullOrEmpty(value)) env[name] = value;
        }
        env["SystemRoot"] = env["WINDIR"] = Windows;
        env["LOCALAPPDATA"] = Local;
        env["TEMP"] = env["TMP"] = Path.Combine(Local, "Wolfari", "tmp");
        env["PATH"] = String.Join(";", Tools.Select(Path.GetDirectoryName).Concat(new [] {SystemDir, Windows}).Distinct());
        env["PATHEXT"] = ".EXE";
        env["GIT_OPTIONAL_LOCKS"] = "0";
        env["GIT_TERMINAL_PROMPT"] = "0";
        env["GH_PROMPT_DISABLED"] = "1";
        env["GH_NO_UPDATE_NOTIFIER"] = "1";
        env["GH_NO_EXTENSION_UPDATE_NOTIFIER"] = "1";
        return start;
    }

    static string Query(string args) {
        var info = StartInfo(Git, "-c core.fsmonitor=false -c core.hooksPath=NUL " + args);
        info.RedirectStandardOutput = info.RedirectStandardError = true;
        using (Process p = Process.Start(info)) {
            var output = p.StandardOutput.ReadToEndAsync();
            var errors = p.StandardError.ReadToEndAsync();
            if (!p.WaitForExit(30000)) { p.Kill(); throw new TimeoutException(); }
            Require(p.ExitCode == 0 && errors.Result.Length == 0);
            return output.Result.TrimEnd('\r','\n');
        }
    }

    static void CheckCheckout() {
        Trusted(Root);
        Trusted(Path.Combine(Root, ".git"));
        Require(Directory.Exists(Path.Combine(Root, ".git")));
        foreach (string pin in Config.Skip(8)) {
            string[] parts = pin.Split('|');
            string file = Path.Combine(Root, parts[0].Replace('/', '\\'));
            Trusted(file);
            using (FileStream input = File.OpenRead(file))
            using (SHA256 hash = SHA256.Create()) {
                FileInfoNative info;
                Require(GetFileInformationByHandle(input.SafeFileHandle, out info) && info.links == 1);
                Require(BitConverter.ToString(hash.ComputeHash(input)).Replace("-", "") == parts[1]);
            }
        }
        Trusted(Path.Combine(Local, "Wolfari", "tmp"));
        foreach (string tool in Tools) Trusted(tool);
        Require(Query("rev-parse HEAD") == Commit && Query("rev-parse --abbrev-ref HEAD") == "HEAD" &&
                Regex.IsMatch(Query("remote get-url origin"), @"^(https://github\.com/|git@github\.com:)Wolfari-Labs/Wolfari-backend(\.git)?$") &&
                Query("status --porcelain=v1 --untracked-files=all --ignored") == "" &&
                Query("ls-files -v").Split('\n').All(line => line.StartsWith("H ")));
        // Reject both replacement binaries in the checkout and ambiguous resolution
        // across pinned tool directories. Never consult the caller's PATH.
        foreach (string tool in Tools) {
            string name = Path.GetFileName(tool);
            Require(!File.Exists(Path.Combine(Root, name)));
            string first = Tools.Select(p => Path.Combine(Path.GetDirectoryName(p),name)).First(File.Exists);
            Require(String.Equals(first, tool, StringComparison.OrdinalIgnoreCase));
        }
    }

    static void References(ProcessStartInfo start) {
        string target = Environment.GetEnvironmentVariable("WOLFARI_ADMIN_TARGET");
        string key = Environment.GetEnvironmentVariable("WOLFARI_ADMIN_KEY");
        string file = Path.Combine(Local, "Wolfari", "admin.json");
        if (target == null && key == null && File.Exists(file)) {
            var refs = new JavaScriptSerializer().Deserialize<Dictionary<string,string>>(ReadSingleFile(file));
            Require(refs.Count == 2);
            target = refs["target"];
            key = refs["key"];
        }
        if (target == null && key == null) return;
        Require(!String.IsNullOrEmpty(target) && !String.IsNullOrEmpty(key));
        start.EnvironmentVariables["WOLFARI_ADMIN_TARGET"] = target;
        start.EnvironmentVariables["WOLFARI_ADMIN_KEY"] = key;
    }

    static int Main(string[] args) {
        try {
            // Never quote or re-parse a free-form argument. Node validates the full command grammar.
            if (args.Length > 6 || (args.Length > 2 && args[0] != "logs") ||
                args.Any(arg => !Regex.IsMatch(arg, @"\A(?:[a-z-]{1,64}|15m|1h|24h)\z"))) {
                Console.Error.WriteLine("Invalid arguments. See wolfari --help.");
                return 2;
            }
            Environment.CurrentDirectory = SystemDir;
            CheckCheckout();
            var start = StartInfo(Node, @"scripts\wolfari-cli.mjs " + String.Join(" ",args));
            if (args.Length > 0 && args[0] != "--help") References(start);
            // The child shares this console. P0 handles Ctrl+C and owns any revocation.
            Console.CancelKeyPress += (sender, e) => { e.Cancel = true; };
            using (var child = Process.Start(start)) {
                child.WaitForExit();
                return child.ExitCode;
            }
        } catch {
            Console.Error.WriteLine("Cannot verify CLI checkout, tools or admin references. See deployment/WINDOWS_CLI.md and install-wolfari.ps1 -Action Update.");
            return 1;
        }
    }
}
