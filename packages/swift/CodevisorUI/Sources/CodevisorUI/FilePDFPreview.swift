#if canImport(AppKit)
  import PDFKit
  import SwiftUI

  struct FilePDFPreview: View {
    let url: URL
    @State private var phase = Phase.loading

    private enum Phase {
      case loading
      case ready(PDFDocument)
      case failed
    }

    var body: some View {
      if case .failed = phase {
        ContentUnavailableView("Preview unavailable", systemImage: "doc", description: Text("Couldn’t open this PDF."))
      } else {
        PDFSurface(document: document)
          .overlay { if case .loading = phase { ProgressView() } }
          .task { await load() }
      }
    }

    private var document: PDFDocument? {
      guard case let .ready(document) = phase else { return nil }
      return document
    }

    private func load() async {
      guard case .loading = phase else { return }
      let pdf = await Self.open(url)
      guard !Task.isCancelled else { return }
      phase = pdf.map(Phase.ready) ?? .failed
    }

    @concurrent
    private nonisolated static func open(_ url: URL) async -> sending PDFDocument? {
      PDFDocument(url: url)
    }
  }

  private struct PDFSurface: NSViewRepresentable {
    let document: PDFDocument?

    func makeNSView(context: Context) -> FilePDFView {
      let view = FilePDFView()
      view.displayMode = .singlePageContinuous
      view.displayDirection = .vertical
      return view
    }

    func updateNSView(_ view: FilePDFView, context: Context) {
      view.show(document)
    }
  }
#endif
