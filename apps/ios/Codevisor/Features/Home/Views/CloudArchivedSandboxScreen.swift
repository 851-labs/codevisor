import CodevisorCore
import SwiftUI

struct CloudArchivedSandboxScreen: View {
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.dismiss) private var dismiss
  let sandbox: ServerSandbox
  @State private var chats: [SavedSandboxChat]?

  private var archives: CloudArchivedSandboxes { environment.cloudArchives }
  private var isRestoring: Bool { archives.restoring.contains(sandbox.id) }

  var body: some View {
    NavigationStack {
      List {
        if let chats {
          ForEach(chats) { chat in
            Section(chat.title) {
              ForEach(chat.messages) { message in
                VStack(alignment: .leading, spacing: 4) {
                  Text(message.fromUser ? "You" : "Agent")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                  Text(message.text)
                    .textSelection(.enabled)
                }
                .padding(.vertical, 2)
              }
            }
          }
        } else {
          ProgressView()
            .frame(maxWidth: .infinity)
            .listRowBackground(Color.clear)
        }
      }
      .navigationTitle(sandbox.workspaceName ?? sandbox.name)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Done") { dismiss() }
        }
        ToolbarItem(placement: .primaryAction) {
          Button(isRestoring ? "Restoring…" : "Restore", action: restore)
            .disabled(isRestoring)
        }
      }
      .alert("Couldn’t restore it", isPresented: errorShown) {
        Button("OK", role: .cancel) {}
      } message: {
        Text(archives.errorMessage ?? "")
      }
    }
    .task { chats = await archives.chats(of: sandbox) }
  }

  private var errorShown: Binding<Bool> {
    Binding(get: { archives.errorMessage != nil && !isRestoring }, set: { _ in archives.clearError() })
  }

  private func restore() {
    Task {
      if await archives.restore(sandbox) != nil { dismiss() }
    }
  }
}
