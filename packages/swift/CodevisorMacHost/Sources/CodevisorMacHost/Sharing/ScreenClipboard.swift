import Foundation
import ScreenSharing

@MainActor
struct ScreenClipboard {
  static var shared = ScreenClipboard()
  private let pasteboard: ScreenSharingPasteboard
  private var archive = Data()

  init(pasteboard: ScreenSharingPasteboard = .init()) { self.pasteboard = pasteboard }

  mutating func read(automatic: Bool, size: UInt64) -> Data {
    if !archive.isEmpty, size == UInt64(archive.count) {
      defer { archive = Data() }
      return archive
    }
    archive = contents(automatic: automatic) ?? Data()
    return archive
  }

  func contents(automatic: Bool) -> Data? {
    if automatic, pasteboard.isPrivate { return nil }
    guard let data = try? pasteboard.read(richContent: true).archived(),
      data.count <= ScreenSharingClipboardMessage.maximumContentBytes
    else { return nil }
    return data
  }

  func write(_ data: Data) -> Bool {
    guard let content = try? ScreenSharingClipboardContent.unarchived(data) else { return false }
    return (try? pasteboard.write(content)) != nil
  }
}
