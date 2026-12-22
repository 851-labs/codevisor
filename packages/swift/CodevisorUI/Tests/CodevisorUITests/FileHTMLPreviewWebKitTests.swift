import AppKit
import CodevisorClient
import Foundation
import Testing
import WebKit

@testable import CodevisorUI

@MainActor
@Suite("File HTML preview in WebKit", .timeLimit(.minutes(1)))
struct FileHTMLPreviewWebKitTests {
  private let address = FileHTMLPreviewAddress(document: "/work/site/index.html", rootPath: "/work/app")
  private let site = FakeSite()

  @Test func pagesLoadTheirRelativeResourcesButCannotReadOtherFiles() async throws {
    let handler = handler()
    let view = try await load(handler)
    defer { view.stopLoading() }

    let color = try await view.evaluateJavaScript("getComputedStyle(document.body).color") as? String
    let outside =
      try await view.callAsyncJavaScript(
        "try { await fetch('/etc/hosts'); return 'read' } catch { return 'blocked' }",
        arguments: [:], in: nil, contentWorld: .page) as? String

    #expect(color == "rgb(1, 2, 3)")
    #expect(outside == "blocked")
    #expect(await site.reads == ["/work/site/style.css", "/work/site/etc/hosts", "/work/app/etc/hosts"])
  }

  @Test("Media can ask for any part of a file, and long parts arrive in full")
  func byteRanges() async throws {
    let size = FileByteRange.chunkSize + 10
    await site.add("/work/site/clip.mp4", Data((0..<size).map { UInt8(truncatingIfNeeded: $0 % 251) }))
    let view = try await load(handler())
    defer { view.stopLoading() }

    #expect(try await fetch("clip.mp4", range: "bytes=2-4", in: view) == "206 bytes 2-4/\(size) 3 2 4")
    #expect(
      try await fetch("clip.mp4", range: "bytes=1-", in: view)
        == "206 bytes 1-\(size - 1)/\(size) \(size - 1) 1 \((size - 1) % 251)")
  }

  @Test("Pages whose text can't be edited load from disk in their own encoding", arguments: [false, true])
  func pagesFromDisk(isUTF8: Bool) async throws {
    let declared = isUTF8 ? "" : #"<meta charset="windows-1252">"#
    let html = #"<!doctype html>\#(declared)<link rel="stylesheet" href="style.css"><body>café</body>"#
    await site.add("/work/site/index.html", try #require(html.data(using: isUTF8 ? .utf8 : .windowsCP1252)))
    let handler = handler(pageText: nil)
    let view = try await load(handler)
    defer { view.stopLoading() }

    #expect(try await view.evaluateJavaScript("document.body.textContent") as? String == "café")
    #expect(try await view.evaluateJavaScript("getComputedStyle(document.body).color") as? String == "rgb(1, 2, 3)")
    await site.change("/work/site/index.html")
    #expect(await handler.resourcesChanged())
  }

  @Test func changesToFilesThePageLoadedAreDetected() async throws {
    let handler = handler()
    let view = try await load(handler)
    defer { view.stopLoading() }

    #expect(!(await handler.resourcesChanged()))
    await site.change("/work/site/other.css")
    #expect(!(await handler.resourcesChanged()))
    await site.change("/work/site/style.css")
    #expect(await handler.resourcesChanged())
  }

  @Test func deletedResourcesCountAsChangedButUnreachableMachinesDoNot() async throws {
    let handler = handler()
    let view = try await load(handler)
    defer { view.stopLoading() }

    await site.fail(with: URLError(.notConnectedToInternet))
    #expect(!(await handler.resourcesChanged()))
    await site.fail(with: CodevisorServerClientError.httpStatus(404, #"{"code":"not_found","error":"Deleted"}"#))
    #expect(await handler.resourcesChanged())
  }

  private func fetch(_ file: String, range: String, in view: WKWebView) async throws -> String? {
    let script = """
      const response = await fetch(file, { headers: { Range: range } })
      const bytes = new Uint8Array(await response.arrayBuffer())
      return [response.status, response.headers.get("Content-Range"), bytes.length, bytes[0], bytes.at(-1)].join(" ")
      """
    return try await view.callAsyncJavaScript(
      script, arguments: ["file": file, "range": range], in: nil, contentWorld: .page) as? String
  }

  private func handler(
    pageText: String? = #"<!doctype html><link rel="stylesheet" href="style.css"><body>hi</body>"#
  ) -> FileHTMLSchemeHandler {
    FileHTMLSchemeHandler(
      address: address, pageText: { pageText },
      read: { [site] in try await site.read($0, range: $1) }, version: { [site] in try await site.version($0) })
  }

  private func load(_ handler: FileHTMLSchemeHandler) async throws -> WKWebView {
    _ = NSApplication.shared
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.setURLSchemeHandler(handler, forURLScheme: FileHTMLPreviewAddress.scheme)
    let view = WKWebView(frame: .zero, configuration: configuration)
    try await PageLoad().load(view, url: address.pageURL)
    return view
  }
}

private actor FakeSite {
  private(set) var reads: [String] = []
  private var files = ["/work/site/style.css": Data("body { color: rgb(1, 2, 3) }".utf8)]
  private var versions: [String: String] = [:]
  private var failure: (any Error)?

  func add(_ path: String, _ data: Data) { files[path] = data }

  func read(_ path: String, range: ClosedRange<Int>?) throws -> ServerFileContents {
    reads.append(path)
    guard let data = files[path] else {
      throw CodevisorServerClientError.httpStatus(404, #"{"code":"not_found","error":"No such file"}"#)
    }
    let version = versions[path, default: "1"]
    guard let range else { return ServerFileContents(data: data, version: version) }
    return ServerFileContents(
      data: data[range.clamped(to: 0...(data.count - 1))], version: version,
      part: ServerFilePart(offset: range.lowerBound, fileSize: data.count))
  }

  func version(_ path: String) throws -> String? {
    if let failure { throw failure }
    return versions[path, default: "1"]
  }

  func change(_ path: String) { versions[path] = "2" }

  func fail(with error: any Error) { failure = error }
}

@MainActor
private final class PageLoad: NSObject, WKNavigationDelegate {
  private var continuation: CheckedContinuation<Void, any Error>?

  func load(_ view: WKWebView, url: URL) async throws {
    view.navigationDelegate = self
    defer { view.navigationDelegate = nil }
    try await withCheckedThrowingContinuation { continuation in
      self.continuation = continuation
      view.load(URLRequest(url: url))
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(.success(())) }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
    finish(.failure(error))
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error
  ) {
    finish(.failure(error))
  }

  private func finish(_ result: Result<Void, any Error>) {
    continuation?.resume(with: result)
    continuation = nil
  }
}
