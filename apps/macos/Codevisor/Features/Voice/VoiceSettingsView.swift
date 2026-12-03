import CodevisorCore
import CodevisorVoice
import SwiftUI

struct VoiceSettingsView: View {
  @Environment(AppEnvironment.self) private var environment
  @State private var model: VoiceSettingsModel?
  @State private var previews: VoicePreviewPlayer?

  var body: some View {
    Form {
      if let model, let previews {
        VoiceApiKeySection(model: model)
        if let settings = model.settings {
          VoicePickerSection(model: model, previews: previews, settings: settings)
        }
        if let message = model.errorMessage ?? previews.errorMessage {
          Section {
            Label(message, systemImage: "exclamationmark.triangle.fill")
              .foregroundStyle(.secondary)
          }
        }
      }
    }
    .formStyle(.grouped)
    .task {
      let client = environment.machines.client(for: CodevisorMachine.local.id)
      let loading = VoiceSettingsModel(client: client)
      model = loading
      previews = VoicePreviewPlayer(client: client, sound: VoicePreviewSpeaker())
      await loading.load()
    }
    .onChange(of: environment.configSync.revisionsByNamespace[VoiceSettingsModel.syncNamespace]) { _, _ in
      Task { await model?.load() }
    }
    .onDisappear { previews?.stop() }
  }
}
