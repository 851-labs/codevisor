import SwiftUI

struct FeedBackButton: View {
  let close: () -> Void

  var body: some View {
    Button("Back to Feed", systemImage: "chevron.backward", action: close)
      .labelStyle(.iconOnly)
      .help("Back to Feed")
      .keyboardShortcut(.cancelAction)
  }
}
