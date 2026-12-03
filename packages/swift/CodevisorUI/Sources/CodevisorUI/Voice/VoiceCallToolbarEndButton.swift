import SwiftUI

struct VoiceCallToolbarEndButton: View {
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Label("End call", systemImage: "phone.down.fill")
    }
    .buttonStyle(.borderedProminent)
    .tint(.red)
    .help("End call")
    .accessibilityIdentifier("voice.call.end")
  }
}
