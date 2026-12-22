import CodevisorCore
import CoreGraphics
import TranscriptKit

extension PreviewFile {
  var modelFormat: FileModelFormat? {
    FileModelFormat(name: FileDocumentLocation.typedName(name, mimeType: mimeType))
  }

  public var isPDF: Bool { mimeType == "application/pdf" || name.lowercased().hasSuffix(".pdf") }

  public var isVideo: Bool { attachmentIsVideo(name: name, mimeType: mimeType) }

  public var hasVisualPreview: Bool { kind == .image || isPDF || isVideo || modelFormat != nil }

  public var thumbnailSymbol: String {
    if modelFormat != nil { return "cube" }
    return isVideo ? "video" : "photo"
  }

  public var modelThumbnailAspectRatio: CGFloat? { modelFormat == nil ? nil : 4.0 / 3.0 }
}
