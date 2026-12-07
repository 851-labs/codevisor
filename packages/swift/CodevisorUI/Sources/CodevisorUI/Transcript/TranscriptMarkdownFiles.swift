import Foundation
import StreamMarkdown
import TranscriptKit

@MainActor
public enum TranscriptMarkdownFiles {
  public static func actions(opener: FileOpener?) -> MarkdownFileActions? {
    guard let opener else { return nil }
    return MarkdownFileActions(
      openImage: { url in
        open(url, opener: opener)
      },
      menu: { url in
        guard let file = file(at: url) else { return [] }
        return opener.menu(for: file).markdownItems(share: opener.transfers.share)
      })
  }

  public static func open(_ url: URL, opener: FileOpener?) -> Bool {
    guard let opener, let file = file(at: url) else { return false }

    opener.open(file)
    return true
  }

  public static func file(at url: URL) -> ViewableFile? {
    markdownImageFile(url.relativeString).map(ViewableFile.init)
  }
}
