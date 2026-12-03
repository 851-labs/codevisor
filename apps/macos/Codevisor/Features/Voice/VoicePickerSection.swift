import CodevisorCore
import SwiftUI

struct VoicePickerSection: View {
  let model: VoiceSettingsModel
  let previews: VoicePreviewPlayer
  let settings: ServerVoiceSettings

  var body: some View {
    Section {
      LabeledContent {
        HStack(spacing: 8) {
          Picker("Voice", selection: selection) {
            ForEach(settings.voices) { voice in
              Text("\(voice.title) (\(voice.detail))").tag(voice.id)
            }
          }
          .labelsHidden()
          .fixedSize()
          .disabled(model.isSaving)
          VoicePreviewButton(previews: previews, voice: settings.voice)
            .disabled(!settings.hasApiKey)
        }
      } label: {
        VStack(alignment: .leading, spacing: 3) {
          Text("Voice")
          Text("How a bot sounds on a call. Press play to hear it. A change applies from the next call.")
            .font(.callout)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    } header: {
      Text("Calls")
    }
  }

  private var selection: Binding<String> {
    Binding(
      get: { settings.voice },
      set: { voice in
        previews.stop()
        Task { await model.chooseVoice(voice) }
      }
    )
  }
}
