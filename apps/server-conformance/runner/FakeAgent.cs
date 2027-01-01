using System;
using System.IO;
using System.Runtime.InteropServices;

static class FakeAgent
{
    [DllImport("msvcrt.dll", CharSet = CharSet.Unicode, CallingConvention = CallingConvention.Cdecl, ExactSpelling = true)]
    static extern IntPtr _wspawnv(int mode, string program, [MarshalAs(UnmanagedType.LPArray, ArraySubType = UnmanagedType.LPWStr)] string[] arguments);

    static int Main(string[] args)
    {
        var program = System.Reflection.Assembly.GetExecutingAssembly().Location;
        var version = Path.ChangeExtension(program, "version");
        if (File.Exists(version))
        {
            var response = File.ReadAllLines(version);
            var log = Environment.GetEnvironmentVariable("FAKE_AGENT_LOG");
            if (response[2] == "log" && !String.IsNullOrEmpty(log))
            {
                File.AppendAllText(log, String.Format("{{\"program\":\"{0}\",\"args\":\"{1}\"}}\n", Path.GetFileNameWithoutExtension(program), String.Join(" ", args)));
            }
            Console.WriteLine(response[0]);
            return Int32.Parse(response[1]);
        }
        var node = Environment.GetEnvironmentVariable("FAKE_AGENT_NODE");
        var script = Environment.GetEnvironmentVariable("FAKE_AGENT_PROGRAM");
        if (String.IsNullOrEmpty(script))
        {
            node = File.ReadAllText(Path.Combine(Path.GetDirectoryName(program), "node.txt"));
            script = Path.ChangeExtension(program, "mjs");
        }
        if (String.IsNullOrEmpty(node)) return 1;
        var words = new string[args.Length + 3];
        words[0] = "node";
        words[1] = WindowsArguments.Quote(script);
        for (int i = 0; i < args.Length; i++) words[i + 2] = WindowsArguments.Quote(args[i]);
        return _wspawnv(0, node, words).ToInt32();
    }
}
