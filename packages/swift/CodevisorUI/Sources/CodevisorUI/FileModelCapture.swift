import Observation
import WebKit

@MainActor @Observable
final class FileModelCapture: NSObject, WKScriptMessageHandler {
  private weak var webView: WKWebView?

  var isReady: Bool { webView != nil }

  func install(in configuration: WKWebViewConfiguration) {
    configuration.userContentController.add(self, name: "modelReady")
  }

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, let ready = message.body as? Bool else { return }
    webView = ready ? message.webView : nil
  }

  func snapshot() async -> FileMarkupSnapshot? {
    let script = "window.captureModel(\(Int(FileMarkupSnapshot.maximumSide)))"
    guard let webView, let png = try? await webView.evaluateJavaScript(script) as? String else { return nil }
    return await Self.decode(png)
  }

  @concurrent
  private nonisolated static func decode(_ png: String) async -> FileMarkupSnapshot? {
    let prefix = "data:image/png;base64,"
    guard png.hasPrefix(prefix), let data = Data(base64Encoded: String(png.dropFirst(prefix.count))) else { return nil }
    return await FileMarkupSnapshot.decode(data)
  }
}
