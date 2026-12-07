import CodevisorCore
import CoreGraphics
import Foundation
import Testing
@testable import CodevisorUI

@MainActor
@Suite("Markdown image previews")
struct MarkdownImageLoaderTests {
  @Test(
    "A markdown image previews the same file that opening it shows",
    arguments: [
      "/Users/me/evidence/consent.png",
      "https://attachments.codevisor.invalid/file-1?name=consent.png",
    ])
  func previewsTheOpenedFile(source: String) async throws {
    let requests = PreviewRequests()
    let store = AttachmentImageStore(
      namespace: "markdown-image-\(UUID().uuidString)",
      fetch: { _ in throw URLError(.unsupportedURL) },
      fetchPreview: { source in try await requests.preview(of: source) },
      version: { _ in nil })
    let url = try #require(URL(string: source))
    let opened = try #require(TranscriptMarkdownFiles.file(at: url)?.machineFile)

    let image = await store.markdownImageLoader.image(for: source)

    #expect(image != nil)
    #expect(await requests.sources == [opened.source])
  }
}

private actor PreviewRequests {
  private(set) var sources: [PreviewFile.Source] = []

  func preview(of source: PreviewFile.Source) throws -> Data {
    sources.append(source)
    let context = try #require(
      CGContext(
        data: nil, width: 2, height: 1, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let image = try #require(context.makeImage())
    return try #require(AttachmentPreviewCodec.pngData(for: AttachmentPreviewCodec.osImage(image)))
  }
}
