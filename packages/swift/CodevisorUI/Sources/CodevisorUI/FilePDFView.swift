#if canImport(AppKit)
  import PDFKit

  final class FilePDFView: PDFView {
    private static let maximumZoom: CGFloat = 8
    private var fittedSize: CGSize = .zero
    private var fittedScale: CGFloat?

    func show(_ document: PDFDocument?) {
      guard self.document !== document else { return }
      self.document = document
      fittedSize = .zero
      fittedScale = nil
      if let firstPage = document?.page(at: 0) { fit(firstPage) }
    }

    override func layout() {
      super.layout()
      guard bounds.size != fittedSize, fittedScale == nil || scaleFactor == fittedScale else { return }
      guard let page = currentPage ?? document?.page(at: 0) else { return }
      fit(page)
    }

    private func fit(_ page: PDFPage) {
      guard bounds.width > 0, bounds.height > 0 else { return }
      let size = page.bounds(for: displayBox).size
      guard size.width > 0, size.height > 0 else { return }

      let sideways = page.rotation % 180 != 0
      let width = (sideways ? size.height : size.width) + pageBreakMargins.left + pageBreakMargins.right
      let height = (sideways ? size.width : size.height) + pageBreakMargins.top + pageBreakMargins.bottom
      fittedSize = bounds.size
      let scale = min(bounds.width / width, bounds.height / height)
      minScaleFactor = scale / 4
      maxScaleFactor = max(Self.maximumZoom, scale * 2)
      scaleFactor = scale
      fittedScale = scaleFactor
      if page === document?.page(at: 0) {
        documentView?.scroll(.zero)
      } else {
        go(to: page)
      }
    }
  }
#endif
