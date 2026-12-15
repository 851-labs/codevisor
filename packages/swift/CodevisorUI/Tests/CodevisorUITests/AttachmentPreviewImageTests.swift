#if canImport(AppKit)
  import AppKit
  import Testing

  @testable import CodevisorUI

  struct AttachmentPreviewImageTests {
    @Test("The composer previews an attached SVG at its original aspect ratio")
    func svgPreview() async throws {
      let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).svg")
      defer { try? FileManager.default.removeItem(at: file) }
      let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" width="24" height="12">
          <rect width="24" height="12" fill="green"/>
        </svg>
        """
      try svg.write(to: file, atomically: true, encoding: .utf8)

      let preview = await attachmentPreviewImage(fileURL: file, isVideo: false, isPDF: false)
      let size = try #require(preview?.size)
      #expect(size.width == 2 * size.height)
    }
  }
#endif
