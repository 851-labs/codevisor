using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Web.Script.Serialization;

static class BrowserHost
{
    static int Main(string[] args)
    {
        try
        {
            var path = Assembly.GetExecutingAssembly().Location + ".json";
            var config = new JavaScriptSerializer().Deserialize<string[]>(File.ReadAllText(path));
            var start = new ProcessStartInfo(config[0], WindowsArguments.Quote(config[1]) + " " + WindowsArguments.Quote(config[2])) {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true
            };
            foreach (var arg in args) start.Arguments += " " + WindowsArguments.Quote(arg);
            using (var child = Process.Start(start))
            {
                var input = child.StandardInput.BaseStream;
                new Thread(() => Relay(input)) { IsBackground = true }.Start();
                child.StandardOutput.BaseStream.CopyTo(Console.OpenStandardOutput());
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    static void Relay(Stream destination)
    {
        try
        {
            using (destination)
            using (var source = Console.OpenStandardInput())
            {
                var buffer = new byte[65536];
                int length;
                while ((length = source.Read(buffer, 0, buffer.Length)) > 0)
                {
                    destination.Write(buffer, 0, length);
                    destination.Flush();
                }
            }
        }
        catch (IOException) {}
    }
}
