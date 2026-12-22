import SwiftUI

#if canImport(AppKit)
  import Quartz

  struct NativeFilePreview: View {
    let url: URL

    var body: some View {
      if url.pathExtension.lowercased() == "pdf" {
        FilePDFPreview(url: url).id(url)
      } else {
        QuickLookPreview(url: url)
      }
    }
  }

  private struct QuickLookPreview: NSViewRepresentable {
    let url: URL

    func makeNSView(context: Context) -> QLPreviewView {
      let view = QLPreviewView(frame: .zero, style: .normal)!
      view.shouldCloseWithWindow = false
      return view
    }

    func updateNSView(_ view: QLPreviewView, context: Context) {
      guard view.previewItem?.previewItemURL != url else { return }
      view.previewItem = url as NSURL
    }

    static func dismantleNSView(_ view: QLPreviewView, coordinator: ()) {
      view.close()
    }
  }
#else
  import QuickLook

  struct NativeFilePreview: UIViewControllerRepresentable {
    let url: URL
    func makeCoordinator() -> Coordinator { Coordinator(url: url) }
    func makeUIViewController(context: Context) -> QLPreviewController {
      let view = QLPreviewController()
      view.dataSource = context.coordinator
      return view
    }
    func updateUIViewController(_ view: QLPreviewController, context: Context) {
      if context.coordinator.url != url { context.coordinator.url = url; view.reloadData() }
    }
    final class Coordinator: NSObject, QLPreviewControllerDataSource {
      var url: URL
      init(url: URL) { self.url = url }
      func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
      func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
        url as NSURL
      }
    }
  }
#endif
