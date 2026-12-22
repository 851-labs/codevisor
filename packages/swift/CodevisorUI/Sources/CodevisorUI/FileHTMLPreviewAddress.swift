import CodevisorCore
import Foundation

struct FileHTMLPreviewAddress: Equatable, Sendable {
  static let scheme = "codevisor-file"
  private static let host = "preview"

  let page: String
  private let roots: [String]

  init(document path: String, rootPath: String) {
    if FileDocumentLocation.isSavedCopy(path) {
      page = "/" + FileDocumentLocation.name(path)
      roots = []
    } else {
      page = ServerFilePath.slashed(path)
      roots = [ServerFilePath.parent(of: page), ServerFilePath.slashed(rootPath)].filter { !$0.isEmpty }
    }
  }

  var pageURL: URL { Self.url(for: page) }

  func isPage(_ url: URL) -> Bool { Self.path(of: url) == page }

  func files(for path: String) -> [String] {
    let file = ServerFilePath.slashed(path)
    guard !Self.hasDotSegments(file) else { return [] }
    guard file != page else { return [page] }

    var files = isInsideRoot(file) ? [file] : []
    for nested in siteRelativeFiles(for: file) where !files.contains(nested) { files.append(nested) }
    return files
  }

  private func isInsideRoot(_ file: String) -> Bool {
    roots.contains { ServerFilePath.relative(file, to: $0) != nil }
  }

  private func siteRelativeFiles(for file: String) -> [String] {
    guard file.hasPrefix("/") else { return [] }
    return roots.map { ServerFilePath.appending(String(file.dropFirst()), to: $0) }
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
