import CodevisorCore
import SwiftUI
import WebKit

struct FileHTMLPreview: View {
  let document: FileDocumentModel
  let rootPath: String
  let client: any CodevisorServerClienting
  let openFile: (String) -> Bool
  let openWebLink: (URL) -> Bool
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    FileHTMLWebView(
      text: document.text, isActive: scenePhase == .active, makeResources: makeResources, openFile: openFile,
      openWebLink: { url in if !openWebLink(url) { openURL(url) } },
      openExternally: { openURL($0) }
    )
    .id(document.path)
  }

  private func makeResources() -> FileHTMLSchemeHandler {
    let address = FileHTMLPreviewAddress(document: document.path, rootPath: rootPath)
    return FileHTMLSchemeHandler(
      address: address,
      pageText: { [weak document] in document?.snapshot?.content == nil ? nil : document?.text },
      read: { [client, path = document.path] file, range in
        if file == address.page, FileDocumentLocation.isSavedCopy(path) {
          return ServerFileContents(data: try await FileDocumentLocation.data(path: path, client: client), version: nil)
        }
        return try await client.documentContents(path: file, range: range)
      },
      version: { [client] in try await client.documentVersion(path: $0) })
  }
}

@MainActor
struct FileHTMLWebView {
  let text: String
  let isActive: Bool
  let makeResources: () -> FileHTMLSchemeHandler
  var configure: (WKWebViewConfiguration) -> Void = { _ in }
  var openFile: (String) -> Bool = { _ in false }
  var openWebLink: (URL) -> Void = { _ in }
  var openExternally: (URL) -> Void = { _ in }

  func makeCoordinator() -> FileHTMLPreviewController {
    FileHTMLPreviewController(text: text, resources: makeResources(), configure: configure)
  }

  private func update(_ controller: FileHTMLPreviewController) {
    controller.openFile = openFile
    controller.openWebLink = openWebLink
    controller.openExternally = openExternally
    controller.watchesResources = isActive
    controller.show(text)
  }
}

#if canImport(AppKit)
  extension FileHTMLWebView: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView { context.coordinator.webView }
    func updateNSView(_ view: WKWebView, context: Context) { update(context.coordinator) }
    static func dismantleNSView(_ view: WKWebView, coordinator: FileHTMLPreviewController) {
      coordinator.stopWatching()
    }
  }
#else
  extension FileHTMLWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView { context.coordinator.webView }
    func updateUIView(_ view: WKWebView, context: Context) { update(context.coordinator) }
    static func dismantleUIView(_ view: WKWebView, coordinator: FileHTMLPreviewController) {
      coordinator.stopWatching()
    }
  }
#endif
