import AVFoundation
import SwiftUI

struct FileVideoScrubber: View {
  let video: FileVideoFrame

  var body: some View {
    HStack(spacing: 8) {
      step("Previous Frame", symbol: "backward.frame.fill", count: -1)
        .disabled(!video.canStepBack)
      Text(timestamp(video.time))
      Slider(
        value: Binding(get: { video.time.seconds }, set: { video.seek(seconds: $0) }),
        in: 0...video.duration.seconds
      )
      .accessibilityLabel("Video position")
      .accessibilityValue(timestamp(video.time))
      Text(timestamp(video.duration))
        .foregroundStyle(.secondary)
      step("Next Frame", symbol: "forward.frame.fill", count: 1)
        .disabled(!video.canStepForward)
    }
    .font(.callout.monospacedDigit())
    .padding(.horizontal, 12)
    .padding(.top, 6)
    .frame(maxWidth: 660)
    .frame(maxWidth: .infinity)
    .background(.bar)
  }

  private func step(_ title: String, symbol: String, count: Int64) -> some View {
    Button {
      video.step(count)
    } label: {
      Image(systemName: symbol)
        .frame(width: 36, height: 36)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(title)
    .help(title)
  }

  private func timestamp(_ time: CMTime) -> String {
    let hundredths = Int(time.seconds * 100)
    return String(format: "%d:%02d.%02d", hundredths / 6000, hundredths / 100 % 60, hundredths % 100)
  }
}
