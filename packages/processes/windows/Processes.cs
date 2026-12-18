using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

static class Processes
{
    const int ProcessesOnly = 2;
    const int QueryLimitedInformation = 0x1000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry
    {
        public int size, usage, pid;
        public IntPtr defaultHeap;
        public int module, threads, parent, priority, flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string executable;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(int flags, int owner);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool Process32First(IntPtr snapshot, ref Entry process);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool Process32Next(IntPtr snapshot, ref Entry process);
    [DllImport("kernel32.dll")]
    static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll")]
    static extern bool GetProcessTimes(IntPtr handle, out long start, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll")]
    static extern uint SetThreadExecutionState(uint flags);

    static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--inhibit-sleep")
        {
            const uint Continuous = 0x80000000, SystemRequired = 1;
            if (SetThreadExecutionState(Continuous | SystemRequired) == 0) return 1;
            Console.OpenStandardInput().ReadByte();
            SetThreadExecutionState(Continuous);
            return 0;
        }
        if (args.Length == 3 && args[0] == "--shell") return CommandJob.Run(args[1], args[2]);
        Console.OutputEncoding = new UTF8Encoding(false);
        var serializer = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
        string query;
        while ((query = Console.ReadLine()) != null)
        {
            var result = query == "gpu" ? GpuCounters() : Table(query == "commands");
            Console.WriteLine(serializer.Serialize(result));
        }
        return 0;
    }

    static object Table(bool includeCommands)
    {
        var commands = includeCommands ? CommandLines() : new Dictionary<int, string>();
        var processes = Snapshot();
        var result = new List<object>();
        foreach (var pair in processes)
        {
            int pid = pair.Key;
            int parent = pair.Value.Item1;
            long start = pair.Value.Item2;
            Tuple<int, long> owner;
            if (processes.TryGetValue(parent, out owner) && owner.Item2 > start) parent = 0;
            string command;
            commands.TryGetValue(pid, out command);
            result.Add(new { pid, ppid = parent, pgid = 0, startedAt = start.ToString(), state = "R", command = command ?? "" });
        }
        return result;
    }

    static string gpuName;

    static object GpuCounters()
    {
        var engines = new List<object>();
        if (gpuName == null)
        {
            var names = new List<string>();
            using (var query = new ManagementObjectSearcher("SELECT Name FROM Win32_VideoController"))
            using (var rows = query.Get())
                foreach (ManagementObject row in rows)
                    using (row) names.Add(Convert.ToString(row["Name"]));
            gpuName = String.Join(", ", names);
        }
        using (var query = new ManagementObjectSearcher(
            "SELECT Name, UtilizationPercentage FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine"))
        using (var rows = query.Get())
            foreach (ManagementObject row in rows)
                using (row)
                    engines.Add(new { name = Convert.ToString(row["Name"]), percent = Convert.ToDouble(row["UtilizationPercentage"]) });
        return new { model = gpuName, engines };
    }

    static Dictionary<int, Tuple<int, long>> Snapshot()
    {
        var table = new Dictionary<int, Tuple<int, long>>();
        var snapshot = CreateToolhelp32Snapshot(ProcessesOnly, 0);
        if (snapshot == new IntPtr(-1)) throw new Win32Exception();
        try
        {
            var entry = new Entry { size = Marshal.SizeOf(typeof(Entry)) };
            if (!Process32First(snapshot, ref entry)) throw new Win32Exception();
            do
            {
                var process = OpenProcess(QueryLimitedInformation, false, entry.pid);
                if (process == IntPtr.Zero) continue;
                try
                {
                    long start, exit, kernel, user;
                    if (GetProcessTimes(process, out start, out exit, out kernel, out user) && exit == 0)
                        table[entry.pid] = Tuple.Create(entry.parent, start);
                }
                finally { CloseHandle(process); }
            } while (Process32Next(snapshot, ref entry));
        }
        finally { CloseHandle(snapshot); }
        return table;
    }

    static Dictionary<int, string> CommandLines()
    {
        var result = new Dictionary<int, string>();
        using (var query = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process"))
        using (var rows = query.Get())
            foreach (ManagementObject row in rows)
                using (row) result[Convert.ToInt32(row["ProcessId"])] = row["CommandLine"] as string;
        return result;
    }
}
