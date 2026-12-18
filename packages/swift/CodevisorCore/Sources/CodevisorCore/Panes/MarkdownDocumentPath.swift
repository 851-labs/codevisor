import Foundation
import TranscriptKit

public enum MarkdownDocumentPath {
  public static func resolve(_ target: String, relativeTo directory: String) -> String? {
    let target = target.replacingOccurrences(
      of: #":\d+(?::\d+)?$"#, with: "", options: .regularExpression
    )
    guard var path = markdownLocalFilePath(target) else { return nil }
    if path.hasPrefix("file://") {
      guard let url = URL(string: path), url.isFileURL, url.host()?.isEmpty != false else { return nil }
      path = url.path
      if path.hasPrefix("/"), ServerFilePath.isWindows(String(path.dropFirst())) { path.removeFirst() }
    } else {
      path = String(path.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)[0])
    }
    path = path.replacingOccurrences(of: #":\d+(?::\d+)?$"#, with: "", options: .regularExpression)
    guard !path.isEmpty else { return nil }
    if ServerFilePath.isWindows(path) || ServerFilePath.isWindows(directory) {
      return windowsPath(path, relativeTo: directory)
    }
    if !path.hasPrefix("/"), !path.hasPrefix("~/") {
      path = directory + "/" + path
    }
    if path.hasPrefix("~/") {
      return "~" + URL(fileURLWithPath: "/" + path.dropFirst(2)).standardized.path
    }
    guard path.hasPrefix("/") else { return nil }
    return URL(fileURLWithPath: path).standardized.path
  }

  private static func windowsPath(_ path: String, relativeTo directory: String) -> String? {
    let link = path.replacingOccurrences(of: "\\", with: "/")
    guard !link.hasPrefix("//") else { return nil }
    let absolute: String
    if ServerFilePath.isWindows(link) || link.hasPrefix("~/") {
      absolute = link
    } else if link.hasPrefix("/") {
      absolute = String(directory.prefix(2)) + link
    } else {
      absolute = ServerFilePath.slashed(directory) + "/" + link
    }
    let root = absolute.hasPrefix("~/") ? "~/" : String(absolute.prefix(3))
    var segments: [Substring] = []
    for segment in absolute.dropFirst(root.count).split(separator: "/") {
      if segment == ".." {
        _ = segments.popLast()
      } else if segment != "." {
        guard !segment.contains(":") else { return nil }
        segments.append(segment)
      }
    }
    return root + segments.joined(separator: "/")
  }

  public static func isMarkdown(_ path: String) -> Bool {
    ["md", "markdown"].contains((path as NSString).pathExtension.lowercased())
  }
}
