using System.Text;

static class WindowsArguments
{
    public static string Quote(string text)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (var c in text)
        {
            if (c == '\\') { slashes++; continue; }
            result.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            result.Append(c);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }
}
