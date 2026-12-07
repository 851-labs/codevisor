import CodevisorCore
import Foundation
import StreamMarkdown

extension AttachmentImageStore {
  public var markdownImageLoader: MarkdownImageLoader {
    MarkdownImageLoader(id: namespace) { [weak self] source in
      guard let self else { return nil }
      guard let file = markdownImageFile(source) else { return await MarkdownImageLoader.remote.image(for: source) }
      guard let preview = await image(for: file) else { return nil }
      return MarkdownImage(image: preview.image, id: "\(namespace):\(file.id):\(preview.version)")
    }
  }
}

public func markdownImageFile(_ source: String) -> PreviewFile? {
  attachmentImageFile(source) ?? markdownLocalFilePath(source).map { PreviewFile(serverPath: $0) }
}

private func attachmentImageFile(_ source: String) -> PreviewFile? {
  if let file = markdownAttachmentFile(source) { return file }
  guard let url = URL(string: source), url.scheme == "https", url.host == "attachments.codevisor.invalid" else {
    return nil
  }
  let id = String(url.path.dropFirst())
  guard !id.isEmpty, !id.contains("/") else { return nil }
  return PreviewFile(source: .attachment(fileId: id), name: "Image", mimeType: "image/png", kind: .image)
}
