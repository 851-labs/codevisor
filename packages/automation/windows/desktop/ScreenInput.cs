using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;

sealed class ScreenInput
{
    readonly Dictionary<int, int> pressed = new Dictionary<int, int>();
    int buttons;

    public void Key(int symbol, bool down)
    {
        int key;
        if (!down)
        {
            if (pressed.TryGetValue(symbol, out key))
            {
                NativeInput.Key(key, false);
                pressed.Remove(symbol);
            }
            return;
        }
        key = Special(symbol);
        if (key == 0)
        {
            int scalar = (symbol & 0xff000000) == 0x01000000 ? symbol & 0xffffff : symbol;
            if (scalar < 32 || scalar > 0x10ffff || (scalar >= 0xd800 && scalar <= 0xdfff)
                || (scalar >= 0xff00 && scalar <= 0xffff && scalar == symbol)) return;
            var characters = Char.ConvertFromUtf32(scalar);
            if (characters.Length == 1 && pressed.Values.Any(Shortcut))
            {
                var code = NativeInput.VkKeyScan(characters[0]);
                if (code != -1) key = code & 255;
            }
            if (key == 0)
            {
                foreach (char ch in characters)
                {
                    NativeInput.Key(ch, true, true);
                    NativeInput.Key(ch, false, true);
                }
                return;
            }
        }
        if (pressed.Count >= 256) throw new InvalidOperationException("Too many keys held.");
        NativeInput.Key(key, true);
        pressed[symbol] = key;
    }

    public void Pointer(Rectangle bounds, int mask, int x, int y)
    {
        NativeInput.SetCursorPos(bounds.X + Math.Min(x, bounds.Width - 1), bounds.Y + Math.Min(y, bounds.Height - 1));
        Buttons(mask);
        if ((mask & 8) != 0) NativeInput.Mouse(0x800, 120);
        if ((mask & 16) != 0) NativeInput.Mouse(0x800, -120);
        if ((mask & 32) != 0) NativeInput.Mouse(0x1000, -120);
        if ((mask & 64) != 0) NativeInput.Mouse(0x1000, 120);
    }

    public void Release()
    {
        foreach (var key in pressed.Values)
        {
            try { NativeInput.Key(key, false); } catch (InvalidOperationException) {}
        }
        pressed.Clear();
        Buttons(0);
    }

    void Buttons(int mask)
    {
        Button(mask, 1, 2);
        Button(mask, 2, 32);
        Button(mask, 4, 8);
    }

    void Button(int mask, int flag, int down)
    {
        if (((mask ^ buttons) & flag) == 0) return;
        NativeInput.Mouse((mask & flag) == 0 ? down * 2 : down);
        buttons ^= flag;
    }

    static bool Shortcut(int key) { return key == 17 || key == 18 || key == 91 || key == 92; }

    static int Special(int symbol)
    {
        if (symbol >= 0xffbe && symbol <= 0xffd5) return 112 + symbol - 0xffbe;
        switch (symbol)
        {
            case 0xff08: return 8;
            case 0xff09: return 9;
            case 0xff0d: case 0xff8d: return 13;
            case 0xff1b: return 27;
            case 0xff50: return 36;
            case 0xff51: return 37;
            case 0xff52: return 38;
            case 0xff53: return 39;
            case 0xff54: return 40;
            case 0xff55: return 33;
            case 0xff56: return 34;
            case 0xff57: return 35;
            case 0xff63: return 45;
            case 0xffff: return 46;
            case 0xffe1: case 0xffe2: return 16;
            case 0xffe3: case 0xffe4: case 0xffe7: case 0xffe8: return 17;
            case 0xffe5: return 20;
            case 0xffe9: case 0xffea: return 18;
            case 0xffeb: return 91;
            case 0xffec: return 92;
            default: return 0;
        }
    }
}
