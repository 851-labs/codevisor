import CodevisorCore
import SwiftUI

struct VoiceApiKeySection: View {
  let model: VoiceSettingsModel
  @State private var draft = ""

  var body: some View {
    Section {
      if model.settings?.hasApiKey == true {
        LabeledContent("API key") {
          HStack(spacing: 10) {
            Text("Saved")
              .foregroundStyle(.secondary)
            Button("Remove", role: .destructive) {
              Task { await model.removeApiKey() }
            }
          }
        }
      } else {
        SecureField("API key", text: $draft, prompt: Text("Paste key"))
          .privacySensitive()
          .autocorrectionDisabled()
          .onSubmit(save)
        HStack {
          Spacer()
          Button("Save", action: save)
            .disabled(trimmedDraft.isEmpty)
        }
      }
    } header: {
      Text("OpenAI")
    } footer: {
      Text(
        "Calls use OpenAI's voice model and are billed to this key by the minute. The key is shared with your other machines."
      )
    }
    .disabled(model.isSaving)
  }

  private var trimmedDraft: String {
    draft.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private func save() {
    let apiKey = trimmedDraft
    guard !apiKey.isEmpty else { return }

    draft = ""
    Task { await model.saveApiKey(apiKey) }
  }
}
