import Foundation
import ScreenSharing

@MainActor
struct ScreenClipboard {
  static var shared = ScreenClipboard()
  private let pasteboard: ScreenSharingPasteboard
  private var archive = Data()

  init(pasteboard: ScreenSharingPasteboard = .init()) { self.pasteboard = pasteboard }

  mutating func read(automatic: Bool, into output: UnsafeMutablePointer<UInt8>?, _ capacity: UInt64) -> UInt64 {
    if let output, !archive.isEmpty, capacity == UInt64(archive.count) {
      archive.copyBytes(to: output, count: archive.count)
      archive = Data()
      return capacity
    }
    archive = contents(automatic: automatic) ?? Data()
    return UInt64(archive.count)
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
