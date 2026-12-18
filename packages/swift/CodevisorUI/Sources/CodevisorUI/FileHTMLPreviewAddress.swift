import CodevisorCore
import Foundation
import TranscriptKit

struct FileHTMLPreviewAddress: Equatable, Sendable {
  static let scheme = "codevisor-file"
  private static let host = "preview"

  let page: String
  private let roots: [String]

  init(document path: String, rootPath: String) {
    if let attachment = markdownAttachmentFile(path) {
      page = "/" + attachment.name
      roots = []
    } else {
      page = ServerFilePath.slashed(path)
      roots = [ServerFilePath.parent(of: page), ServerFilePath.slashed(rootPath)].filter { !$0.isEmpty }
    }
  }

  var pageURL: URL { Self.url(for: page) }

  func isPage(_ url: URL) -> Bool { Self.path(of: url) == page }

  func allows(_ path: String) -> Bool {
    let file = ServerFilePath.slashed(path)
    guard !Self.hasDotSegments(file) else { return false }
    return file == page || roots.contains { ServerFilePath.relative(file, to: $0) != nil }
  }

  static func url(for path: String) -> URL {
    var components = URLComponents()
    components.scheme = scheme
    components.host = host
    components.path = path.hasPrefix("/") ? path : "/" + ServerFilePath.slashed(path)
    return components.url!
  }

  static func path(of url: URL) -> String? {
    guard url.scheme?.lowercased() == scheme, url.host() == host else { return nil }
    var path = url.path(percentEncoded: false)
    if path.hasPrefix("/"), ServerFilePath.isWindows(String(path.dropFirst())) {
      path = ServerFilePath.slashed(String(path.dropFirst()))
    }
    guard !hasDotSegments(path) else { return nil }
    return path.hasPrefix("/~/") ? String(path.dropFirst()) : path
  }

  private static func hasDotSegments(_ path: String) -> Bool {
    path.split(separator: "/").contains { $0 == "." || $0 == ".." }
  }
}
