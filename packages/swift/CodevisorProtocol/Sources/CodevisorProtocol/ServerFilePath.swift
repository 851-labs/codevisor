import Foundation

public enum ServerFilePath {
  public static func isWindows(_ path: String) -> Bool {
    guard let drive = path.first, drive.isASCII, drive.isLetter else { return false }
    let suffix = path.dropFirst()
    return suffix.hasPrefix(":\\") || suffix.hasPrefix(":/")
  }

  public static func slashed(_ path: String) -> String {
    isWindows(path) ? path.replacingOccurrences(of: "\\", with: "/") : path
  }

  public static func name(_ path: String) -> String {
    (slashed(path) as NSString).lastPathComponent
  }

  public static func parent(of path: String) -> String {
    let parent = (slashed(path) as NSString).deletingLastPathComponent
    guard isWindows(path) else { return parent }
    let rooted = parent.count == 2 ? parent + "/" : parent
    return matchingSeparators(rooted, of: path)
  }

  public static func appending(_ relative: String, to directory: String) -> String {
    let base = slashed(directory)
    let path = base.hasSuffix("/") ? base + relative : base + "/" + relative
    return matchingSeparators(path, of: directory)
  }

  public static func relative(_ path: String, to root: String) -> String? {
    let base = slashed(root)
    let prefix = base.hasSuffix("/") ? base : base + "/"
    let candidate = slashed(path)
    guard candidate.hasPrefix(prefix) else { return nil }
    return String(candidate.dropFirst(prefix.count))
  }

  public static func isValidName(_ name: String, in directory: String) -> Bool {
    guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\0") else { return false }
    guard isWindows(directory) else { return true }
    return !name.hasSuffix(".") && !name.hasSuffix(" ") && !name.contains { #"<>:"\|?*"#.contains($0) }
  }

  private static func matchingSeparators(_ path: String, of directory: String) -> String {
    guard isWindows(directory), directory.dropFirst().hasPrefix(":\\") else { return path }
    return path.replacingOccurrences(of: "/", with: "\\")
  }
}
