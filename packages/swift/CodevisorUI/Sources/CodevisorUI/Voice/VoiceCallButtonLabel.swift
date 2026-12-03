import SwiftUI

struct VoiceCallButtonLabel: View {
  let systemImage: String
  let metrics: VoiceCallMetrics

  var body: some View {
    Image(systemName: systemImage)
      .font(metrics.symbol)
      .scaledFrame(width: metrics.diameter, height: metrics.diameter)
      .contentShape(.circle)
  }
}
