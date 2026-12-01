import CodevisorCore
import SwiftUI

struct TranscriptEventPopoverButton<Label: View>: View {
  let marker: TranscriptEventMarker
  @ViewBuilder let label: (_ isPresented: Bool) -> Label
  @State private var isPresented = false

  var body: some View {
    Button {
      isPresented = true
    } label: {
      label(isPresented)
    }
    .buttonStyle(.plain)
    .accessibilityHint("Shows the message")
    .modifier(TranscriptEventPresentation(marker: marker, isPresented: $isPresented))
  }
}

private struct TranscriptEventPresentation: ViewModifier {
  let marker: TranscriptEventMarker
  @Binding var isPresented: Bool

  func body(content: Content) -> some View {
    #if os(iOS)
      content.sheet(isPresented: $isPresented) {
        TranscriptEventSheet(marker: marker)
      }
    #else
      content.anchoredPopover(isPresented: $isPresented, arrowEdge: .bottom) {
        TranscriptEventPopover(marker: marker)
      }
    #endif
  }
}
