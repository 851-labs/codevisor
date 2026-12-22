import CodevisorCore
import Foundation
import UniformTypeIdentifiers
import WebKit

@MainActor
final class FileHTMLSchemeHandler: NSObject, WKURLSchemeHandler {
  private static let webTypes: [String: String] = [
    "html": "text/html", "htm": "text/html", "css": "text/css", "js": "text/javascript",
    "mjs": "text/javascript", "json": "application/json", "svg": "image/svg+xml", "wasm": "application/wasm",
  ]

  private struct OpenedFile {
    let path: String
    let contents: ServerFileContents
  }

  let address: FileHTMLPreviewAddress
  private let pageText: @MainActor () -> String?
  private let read: @Sendable (String, ClosedRange<Int>?) async throws -> ServerFileContents
  private let version: @Sendable (String) async throws -> String?
  private var running: [ObjectIdentifier: Task<Void, Never>] = [:]
  private var versions: [String: String] = [:]

  init(
    address: FileHTMLPreviewAddress, pageText: @escaping @MainActor () -> String?,
    read: @escaping @Sendable (String, ClosedRange<Int>?) async throws -> ServerFileContents,
    version: @escaping @Sendable (String) async throws -> String?
  ) {
    self.address = address
    self.pageText = pageText
    self.read = read
    self.version = version
  }

  func configuration() -> WKWebViewConfiguration {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.setURLSchemeHandler(self, forURLScheme: FileHTMLPreviewAddress.scheme)
    return configuration
  }

  func resourcesChanged() async -> Bool {
    for (path, served) in versions {
      if await hasChanged(path, from: served) { return true }
    }
    return false
  }

  func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
    let id = ObjectIdentifier(task)
    running[id] = Task { [weak self] in
      await self?.serve(task)
      self?.running[id] = nil
    }
  }

  func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
    running.removeValue(forKey: ObjectIdentifier(task))?.cancel()
  }

  private func serve(_ task: any WKURLSchemeTask) async {
    do {
      try await respond(to: task)
    } catch {
      guard isRunning(task) else { return }
      task.didFailWithError(error)
    }
  }

  private func respond(to task: any WKURLSchemeTask) async throws {
    guard let url = task.request.url, let path = FileHTMLPreviewAddress.path(of: url) else {
      throw URLError(.badURL)
    }
    if path == address.page { return try await respondWithPage(to: task) }

    let range = FileByteRange(header: task.request.value(forHTTPHeaderField: "Range"))
    let file = try await open(path, range: range?.firstChunk)
    try checkRunning(task)
    let type = Self.mimeType(of: path)
    if let range, let part = file.contents.part {
      try await send(range, of: file, size: part.fileSize, as: type, to: task)
    } else {
      send(file.contents.data, as: type, to: task)
    }
  }

  private func respondWithPage(to task: any WKURLSchemeTask) async throws {
    versions.removeAll()
    if let text = pageText() { return send(Data(text.utf8), as: "text/html; charset=utf-8", to: task) }

    let data = try await open(address.page, range: nil).contents.data
    let type = await Self.pageType(of: data)
    try checkRunning(task)
    send(data, as: type, to: task)
  }

  private func open(_ path: String, range: ClosedRange<Int>?) async throws -> OpenedFile {
    var failure: any Error = URLError(.noPermissionsToReadFile)
    for candidate in address.files(for: path) {
      do {
        let contents = try await read(candidate, range)
        versions[candidate] = contents.version
        return OpenedFile(path: candidate, contents: contents)
      } catch {
        guard serverErrorCode(error) == "not_found" else { throw error }
        failure = error
      }
    }
    throw failure
  }

  private func send(_ data: Data, as type: String, to task: any WKURLSchemeTask) {
    task.didReceive(Self.response(to: task, status: 200, headers: ["Content-Type": type]))
    task.didReceive(data)
    task.didFinish()
  }

  private func send(
    _ range: FileByteRange, of file: OpenedFile, size: Int, as type: String, to task: any WKURLSchemeTask
  ) async throws {
    let last = range.last(inFileOf: size)
    let headers = [
      "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": "\(last - range.start + 1)",
      "Content-Range": "bytes \(range.start)-\(last)/\(size)",
    ]
    task.didReceive(Self.response(to: task, status: 206, headers: headers))
    task.didReceive(file.contents.data)

    var next = range.start + file.contents.data.count
    while next <= last {
      let chunk = try await read(file.path, range.chunk(from: next, through: last))
      try checkRunning(task)
      guard chunk.continues(file.contents, at: next) else { throw URLError(.cannotDecodeContentData) }
      task.didReceive(chunk.data)
      next += chunk.data.count
    }
    task.didFinish()
  }

  private func isRunning(_ task: any WKURLSchemeTask) -> Bool {
    !Task.isCancelled && running[ObjectIdentifier(task)] != nil
  }

  private func checkRunning(_ task: any WKURLSchemeTask) throws {
    guard isRunning(task) else { throw CancellationError() }
  }

  private func hasChanged(_ path: String, from served: String) async -> Bool {
    do {
      return try await version(path) != served
    } catch {
      return serverErrorCode(error) == "not_found"
    }
  }

  private static func response(
    to task: any WKURLSchemeTask, status: Int, headers: [String: String]
  ) -> URLResponse {
    HTTPURLResponse(
      url: task.request.url!, statusCode: status, httpVersion: "HTTP/1.1",
      headerFields: headers.merging(["Cache-Control": "no-store"]) { header, _ in header })!
  }

  @concurrent
  nonisolated private static func pageType(of data: Data) async -> String {
    String(data: data, encoding: .utf8) == nil ? "text/html" : "text/html; charset=utf-8"
  }

  private static func mimeType(of path: String) -> String {
    let fileExtension = (path as NSString).pathExtension.lowercased()
    return webTypes[fileExtension] ?? UTType(filenameExtension: fileExtension)?.preferredMIMEType
      ?? "application/octet-stream"
  }
}

extension ServerFileContents {
  fileprivate func continues(_ first: ServerFileContents, at offset: Int) -> Bool {
    part?.offset == offset && version == first.version && !data.isEmpty
  }
}
