import CodevisorCore
import SwiftUI

struct VoicePreviewButton: View {
  let previews: VoicePreviewPlayer
  let voice: String

  var body: some View {
    Button {
      Task { await previews.toggle(voice) }
    } label: {
      if isPlaying, previews.isLoading {
        ProgressView()
          .controlSize(.small)
          .frame(width: 16, height: 16)
      } else {
        Image(systemName: isPlaying ? "stop.fill" : "play.fill")
          .frame(width: 16, height: 16)
      }
    }
    .help(title)
    .accessibilityLabel(title)
  }

  private var isPlaying: Bool {
    previews.playingVoice == voice
  }

  private var title: String {
    isPlaying ? "Stop" : "Hear this voice"
  }
}
