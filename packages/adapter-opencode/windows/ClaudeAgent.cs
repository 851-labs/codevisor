using System;
using System.Diagnostics;
using System.Linq;

static class ClaudeAgent
{
    const string Prefix = "CODEVISOR_CLAUDE_AGENT_";

    static int Main(string[] args)
    {
        var start = new ProcessStartInfo { UseShellExecute = false };
        var path = Take(start, "PATH");
        var node = Take(start, "NODE");
        if (String.IsNullOrEmpty(path)) return 1;
        start.FileName = node ?? path;
        if (node != null) args = new[] { path }.Concat(args).ToArray();
        start.Arguments = String.Join(" ", args.Select(WindowsArguments.Quote));
        var unset = Take(start, "UNSET");
        if (!String.IsNullOrEmpty(unset))
            foreach (var key in unset.Split(',')) start.EnvironmentVariables.Remove(key);
        foreach (var key in Take(start, "PASSED").Split(','))
        {
            var value = Take(start, key);
            if (value != null) start.EnvironmentVariables[key] = value;
        }
        using (var child = Process.Start(start))
        {
            child.WaitForExit();
            return child.ExitCode;
        }
    }

    static string Take(ProcessStartInfo start, string key)
    {
        var value = start.EnvironmentVariables[Prefix + key];
        start.EnvironmentVariables.Remove(Prefix + key);
        return value;
    }
}
