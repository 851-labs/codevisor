import SwiftUI

struct VoiceCallActivitySymbol: View {
  var body: some View {
    Image(systemName: "phone.fill")
      .foregroundStyle(.green)
      .accessibilityLabel("Call")
  }
}
