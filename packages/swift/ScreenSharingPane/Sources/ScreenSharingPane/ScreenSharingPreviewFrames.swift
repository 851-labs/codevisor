import Foundation
import ScreenSharing

@MainActor
final class ScreenSharingPreviewFrames {
  private let id = UUID()
  private let source: ScreenSharingFrameMailbox
  let frames: ScreenSharingFrameMailbox

  init(_ source: ScreenSharingFrameMailbox) {
    self.source = source
    frames = source.tap(id)
  }

  func detach() { source.untap(id) }
}
