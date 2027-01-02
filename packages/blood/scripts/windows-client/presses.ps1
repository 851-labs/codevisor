# What another program gets while a window of ours floats over it.
#
#   presses.ps1 -Log build/presses.log      a window of its own, that writes each press and each text to the file
#   presses.ps1 -Press 235,110              moves the real pointer there and presses
#
# With -From the pointer rests there first, and -After says for how many milliseconds it is at the other place before the
# press. 0 sends both at once, faster than any hand. Places are those of the screen at 100 %.
param(
    [Parameter(ParameterSetName = 'Window', Mandatory)][string]$Log,
    [Parameter(ParameterSetName = 'Window')][string]$Color = 'SteelBlue',
    [Parameter(ParameterSetName = 'Window')][int[]]$Place = @(0, 0, 1280, 752),
    [Parameter(ParameterSetName = 'Press', Mandatory)][int[]]$Press,
    [Parameter(ParameterSetName = 'Press')][int[]]$From,
    [Parameter(ParameterSetName = 'Press')][int]$After = 60
)
$ErrorActionPreference = 'Stop'

if ($Press) {
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Hand {
    const uint Mouse = 0, Move = 1, Down = 2, Up = 4, Absolute = 0x8000;
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint Type, Padding; public int X, Y; public uint Data, Flags, Time; public IntPtr Extra; }
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] all, int size);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int which);
    static Input At(int x, int y, uint flags) {
        return new Input { Type = Mouse, X = (x * 65536 + 32768) / GetSystemMetrics(0), Y = (y * 65536 + 32768) / GetSystemMetrics(1), Flags = Absolute | Move | flags };
    }
    static void Send(params Input[] all) {
        if (SendInput((uint)all.Length, all, Marshal.SizeOf(typeof(Input))) != all.Length) throw new Exception("Windows took no input");
    }
    public static void Go(int x, int y) { Send(At(x, y, 0)); }
    public static void Press(int x, int y) { Send(At(x, y, Down), At(x, y, Up)); }
    public static void GoAndPress(int x, int y) { Send(At(x, y, 0), At(x, y, Down), At(x, y, Up)); }
}
'@
    if ($From) { [Hand]::Go($From[0], $From[1]); Start-Sleep -Milliseconds 200 }
    if ($After -le 0) { [Hand]::GoAndPress($Press[0], $Press[1]); return }
    [Hand]::Go($Press[0], $Press[1])
    Start-Sleep -Milliseconds $After
    [Hand]::Press($Press[0], $Press[1])
    return
}

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$file = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Log)
[IO.File]::WriteAllText($file, '')
$say = { param([string]$line) [IO.File]::AppendAllText($file, "$line`n") }
$window = New-Object Windows.Forms.Form -Property @{
    Text = 'Another program'; FormBorderStyle = 'None'; StartPosition = 'Manual'; BackColor = $Color
    Bounds = New-Object Drawing.Rectangle $Place[0], $Place[1], $Place[2], $Place[3]
}
$field = New-Object Windows.Forms.TextBox -Property @{ Left = $Place[2] - 340; Top = $Place[3] - 60; Width = 300 }
$window.Controls.Add($field)
$window.Add_MouseDown({ $at = [Windows.Forms.Cursor]::Position; & $say "press $($_.Button) $($at.X),$($at.Y)"; $field.Focus() })
$field.Add_TextChanged({ & $say "text $($field.Text)" })
$window.Add_Activated({ & $say 'in front' })
$window.Add_Deactivate({ & $say 'behind' })
[void]$window.ShowDialog()
