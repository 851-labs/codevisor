import CodevisorCore
import SwiftUI

struct TranscriptContentRetry: View {
  let controller: SessionController
  let id: UUID
  @State private var loading = false

  var body: some View {
    HStack {
      Text("Couldn’t load the full message.")
        .foregroundStyle(.secondary)
      if loading {
        ProgressView().controlSize(.small)
      } else {
        Button("Retry") {
          loading = true
          Task {
            await controller.retryTranscriptContent(id: id)
            loading = false
          }
        }
        .buttonStyle(.borderless)
      }
    }
    .font(.callout)
  }
}
