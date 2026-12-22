import PDFKit

@MainActor
final class FilePDFMarkup {
  weak var view: PDFView?

  func choices(url: URL) -> [FileMarkupSource.Choice] {
    guard let view, let document = view.document else { return [] }
    var indices = view.visiblePages.map { document.index(for: $0) }
    if indices.isEmpty, let page = view.currentPage { indices.append(document.index(for: page)) }
    return Self.choices(url: url, indices: indices)
  }

  static func choices(url: URL, indices: [Int]) -> [FileMarkupSource.Choice] {
    indices.sorted().map { index in
      FileMarkupSource.Choice(title: "Page \(index + 1)") { await snapshot(url: url, index: index) }
    }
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
