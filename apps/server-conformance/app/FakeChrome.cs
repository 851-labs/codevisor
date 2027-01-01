using System;
using System.IO;

static class FakeChrome
{
    static void Main(string[] args)
    {
        File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "opened.txt"),
            Environment.GetCommandLineArgs()[0] + " " + string.Join(" ", args));
    }
}
