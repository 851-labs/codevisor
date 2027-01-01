import Foundation
import ScreenSharing

@MainActor
enum ScreenClipboard {
  private static let pasteboard = ScreenSharingPasteboard()
  private static var archive = Data()

  static func read(automatic: Bool, into output: UnsafeMutablePointer<UInt8>?, _ capacity: UInt64) -> UInt64 {
    if let output, !archive.isEmpty, capacity == UInt64(archive.count) {
      archive.copyBytes(to: output, count: archive.count)
      archive = Data()
      return capacity
    }
    archive = Data()
    if automatic, pasteboard.isPrivate { return 0 }
    guard let content = try? pasteboard.read(richContent: true), let data = try? content.archived(),
      data.count <= ScreenSharingClipboardMessage.maximumContentBytes
    else { return 0 }
    archive = data
    return UInt64(data.count)
  }

  static func write(_ data: Data) -> Bool {
    guard let content = try? ScreenSharingClipboardContent.unarchived(data) else { return false }
    return (try? pasteboard.write(content)) != nil
  }
}
