import CodevisorCore
import Foundation

struct FileModelResources: Sendable {
  let path: String
  let format: FileModelFormat
  let text: String?

  private static let companionTypes: Set<String> = [
    "bin", "mtl", "png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "usd", "usda", "usdc",
  ]

  @concurrent
  static func page(for format: FileModelFormat) async throws -> String {
    let template = try String(contentsOf: Self.resource("index", extension: "html"), encoding: .utf8)
    return template.replacingOccurrences(of: "MODEL_FORMAT", with: format.rawValue)
  }

  @MainActor
  func handler(page: String, client: any CodevisorServerClienting) -> FileHTMLSchemeHandler {
    Self.handler(
      page: page, read: { try await read($0, client: client) },
      version: { request in
        guard let path = companion(request) else { return nil }
        return try await client.documentVersion(path: path)
      })
  }

  @MainActor
  static func handler(
    page: String, read: @escaping @Sendable (String) async throws -> ServerFileContents,
    version: @escaping @Sendable (String) async throws -> String? = { _ in nil }
  ) -> FileHTMLSchemeHandler {
    FileHTMLSchemeHandler(
      address: FileHTMLPreviewAddress(document: "/viewer/index.html", rootPath: "/asset"),
      pageText: { page },
      read: { request, _ in
        if request == "/viewer/viewer.js" { return try await script() }
        return try await read(request)
      }, version: version)
  }

  @concurrent
  private static func script() async throws -> ServerFileContents {
    let script = try Data(contentsOf: resource("viewer", extension: "js"), options: .mappedIfSafe)
    return ServerFileContents(data: script, version: nil)
  }

  func companion(_ request: String) -> String? {
    guard !FileDocumentLocation.isSavedCopy(path),
      let relative = ServerFilePath.relative(request, to: "/asset"),
      Self.companionTypes.contains((relative as NSString).pathExtension.lowercased()),
      relative.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({
        ServerFilePath.isValidName(String($0), in: path)
      })
    else { return nil }

    return ServerFilePath.appending(relative, to: ServerFilePath.parent(of: path))
  }

  @concurrent
  private func read(_ request: String, client: any CodevisorServerClienting) async throws -> ServerFileContents {
    if request == "/asset/model.\(format.rawValue)" {
      if let text { return ServerFileContents(data: Data(text.utf8), version: nil) }
      let data = try await FileDocumentLocation.data(path: path, client: client)
      return ServerFileContents(data: data, version: nil)
    }
    guard let file = companion(request) else { throw URLError(.noPermissionsToReadFile) }
    return try await client.documentContents(path: file, range: nil)
  }

  private static func resource(_ name: String, extension suffix: String) throws -> URL {
    guard let url = Bundle.module.url(forResource: name, withExtension: suffix, subdirectory: "ModelViewer") else {
      throw URLError(.fileDoesNotExist)
    }
    return url
  }
}
