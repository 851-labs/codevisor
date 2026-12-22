import PDFKit
import SwiftUI

struct FilePDFPreview: View {
  let url: URL
  @State private var markup = FilePDFMarkup()
  @State private var phase = Phase.loading

  private enum Phase {
    case loading
    case ready(PDFDocument)
    case failed
  }

  var body: some View {
    if case .failed = phase {
      #if canImport(AppKit)
        ContentUnavailableView("Preview unavailable", systemImage: "doc", description: Text("Couldn’t open this PDF."))
      #else
        NativeFilePreview(url: url)
      #endif
    } else {
      PDFSurface(document: document, markup: markup)
        .modifier(
          FileMarkupCapture(
            ready: document?.isLocked == false,
            choices: { [markup, url] in
              markup.choices(url: url)
            })
        )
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
    #if os(iOS)
      guard let pdf, !pdf.isLocked, pdf.pageCount > 0 else {
        phase = .failed
        return
      }
      phase = .ready(pdf)
    #else
      phase = pdf.map(Phase.ready) ?? .failed
    #endif
  }

  @concurrent
  private nonisolated static func open(_ url: URL) async -> sending PDFDocument? {
    PDFDocument(url: url)
  }
}

private struct PDFSurface {
  let document: PDFDocument?
  let markup: FilePDFMarkup
}

#if canImport(AppKit)
  extension PDFSurface: NSViewRepresentable {
    func makeNSView(context: Context) -> FilePDFView {
      let view = FilePDFView()
      markup.view = view
      view.displayMode = .singlePageContinuous
      view.displayDirection = .vertical
      return view
    }

    func updateNSView(_ view: FilePDFView, context: Context) {
      view.show(document)
    }
  }
#else
  extension PDFSurface: UIViewRepresentable {
    func makeUIView(context: Context) -> PDFView {
      let view = PDFView()
      markup.view = view
      view.displayMode = .singlePageContinuous
      view.displayBox = .cropBox
      return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
      guard view.document !== document else { return }
      view.document = document
      view.autoScales = true
    }
  }
#endif
