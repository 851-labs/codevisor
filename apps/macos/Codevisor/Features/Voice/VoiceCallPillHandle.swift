import AppKit
import SwiftUI

struct VoiceCallPillHandle: NSViewRepresentable {
  let help: String
  let onClick: () -> Void
  let onMove: () -> Void

  func makeNSView(context: Context) -> VoiceCallPillHandleView {
    VoiceCallPillHandleView()
  }

  func updateNSView(_ view: VoiceCallPillHandleView, context: Context) {
    view.toolTip = help
    view.onClick = onClick
    view.onMove = onMove
  }
}
