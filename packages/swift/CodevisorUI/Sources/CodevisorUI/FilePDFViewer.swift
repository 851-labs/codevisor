import PDFKit
import SwiftUI

struct FilePDFViewer: View {
  let url: URL
  @State private var phase = Phase.loading

  private enum Phase {
    case loading
    case ready(PDFView)
    case systemPreview
  }

  var body: some View {
    switch phase {
    case .loading:
      ProgressView("Loading PDF…").task { await load() }
    case let .ready(view):
      FilePDFSurface(view: view)
        .modifier(
          FileMarkupCapture(choices: { [weak view, url] in
            guard let view, let document = view.document else { return [] }
            let indices = view.visiblePages.map { document.index(for: $0) }
            if indices.isEmpty, let page = view.currentPage {
              return Self.choices(url: url, indices: [document.index(for: page)])
            }
            return Self.choices(url: url, indices: indices)
          }))
    case .systemPreview:
      NativeFilePreview(url: url)
    }
  }

  static func choices(url: URL, indices: [Int]) -> [FileMarkupSource.Choice] {
    indices.sorted().map { index in
      FileMarkupSource.Choice(title: "Page \(index + 1)") { await snapshot(url: url, index: index) }
    }
  }

  private func load() async {
    guard let document = await Self.open(url), !document.isLocked, document.pageCount > 0 else {
      phase = .systemPreview
      return
    }
    let view = PDFView()
    view.displayMode = .singlePageContinuous
    view.displayBox = .cropBox
    view.document = document
    view.autoScales = true
    phase = .ready(view)
  }

  @concurrent
  private nonisolated static func open(_ url: URL) async -> sending PDFDocument? {
    PDFDocument(url: url)
  }

  @concurrent
  nonisolated static func snapshot(url: URL, index: Int) async -> FileMarkupSnapshot? {
    guard let document = PDFDocument(url: url), index >= 0, index < document.pageCount,
      let page = document.page(at: index)
    else { return nil }

    let bounds = page.bounds(for: .cropBox).applying(page.transform(for: .cropBox))
    guard !bounds.isEmpty, bounds.width.isFinite, bounds.height.isFinite else { return nil }
    let scale = min(3, FileMarkupSnapshot.maximumSide / max(bounds.width, bounds.height))
    let width = Int(ceil(bounds.width * scale))
    let height = Int(ceil(bounds.height * scale))
    guard
      let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }

    context.setFillColor(CGColor(gray: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.scaleBy(x: scale, y: scale)
    page.draw(with: .cropBox, to: context)
    guard let image = context.makeImage() else { return nil }
    return FileMarkupSnapshot(image: image, context: "page \(index + 1)")
  }
}

#if canImport(AppKit)
  private struct FilePDFSurface: NSViewRepresentable {
    let view: PDFView
    func makeNSView(context: Context) -> PDFView { view }
    func updateNSView(_ view: PDFView, context: Context) {}
  }
#else
  private struct FilePDFSurface: UIViewRepresentable {
    let view: PDFView
    func makeUIView(context: Context) -> PDFView { view }
    func updateUIView(_ view: PDFView, context: Context) {}
  }
#endif
