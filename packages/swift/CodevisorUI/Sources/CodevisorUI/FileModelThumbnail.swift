import CodevisorCore
import Foundation
import WebKit

@MainActor
final class FileModelThumbnail: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
  private static let timeout = Duration.seconds(60)
  private let result = AsyncStream.makeStream(of: Data.self)

  static func render(_ data: Data, format: FileModelFormat) async -> Data? {
    guard !data.isEmpty, data.count <= FileMediaPreview.byteLimit,
      let page = try? await FileModelResources.page(for: format)
    else { return nil }

    let resources = FileModelResources.handler(page: page) { request in
      guard request == "/asset/model.\(format.rawValue)" else { throw URLError(.noPermissionsToReadFile) }
      return ServerFileContents(data: data, version: nil)
    }
    return await FileModelThumbnail().load(resources)
  }

  private func load(_ resources: FileHTMLSchemeHandler) async -> Data? {
    let configuration = resources.configuration()
    configuration.preferences.inactiveSchedulingPolicy = .none
    configuration.userContentController.add(self, name: "modelThumbnail")
    let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 480, height: 360), configuration: configuration)
    view.navigationDelegate = self
    let deadline = Task {
      try await Task.sleep(for: Self.timeout)
      result.continuation.finish()
    }
    defer {
      deadline.cancel()
      view.stopLoading()
      configuration.userContentController.removeScriptMessageHandler(forName: "modelThumbnail")
    }
    view.load(URLRequest(url: resources.address.pageURL))
    var iterator = result.stream.makeAsyncIterator()
    return await iterator.next()
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    defer { result.continuation.finish() }
    let prefix = "data:image/png;base64,"
    guard message.frameInfo.isMainFrame, let png = message.body as? String, png.hasPrefix(prefix),
      let bytes = Data(base64Encoded: String(png.dropFirst(prefix.count)))
    else { return }

    result.continuation.yield(bytes)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    result.continuation.finish()
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    result.continuation.finish()
  }
}
