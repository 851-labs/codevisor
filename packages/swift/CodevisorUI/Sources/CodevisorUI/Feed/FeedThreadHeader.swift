import SwiftUI

struct FeedThreadHeader: View {
  let close: () -> Void

  var body: some View {
    HStack(spacing: 6) {
      Button("Back to Feed", systemImage: "chevron.left", action: close)
        .labelStyle(.iconOnly)
        .font(.system(size: Typography.IconSize.toolbar, weight: .semibold))
        .buttonStyle(HoverIconButtonStyle(shape: .chip))
        .hoverChipOverflow()
        .help("Back to Feed")
        .keyboardShortcut(.cancelAction)
      Text("Post")
        .font(.headline)
    }
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .feedColumn()
  }
}
