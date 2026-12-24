import CodevisorCore
import ScreenSharingPane
import SwiftUI

struct ChatInspectorDesktop: View {
  struct Session: Identifiable {
    let id = UUID()
    let model: ScreenSharingPaneModel
  }

  let session: Session
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      ScreenSharingPaneView(model: session.model, pane: session.id)
        .navigationTitle(session.model.selectedDisplay?.name ?? "Desktop")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(role: .close) { dismiss() }
          }
          ScreenSharingPaneToolbar(model: session.model)
        }
    }
  }
}
