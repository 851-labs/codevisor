import CodevisorCore
import CodevisorUI
import SwiftUI

struct ChatInspectorHarness: View {
  let subject: ChatInspectorSubject
  @State private var model = WorkspaceInspectorHarnessModel()

  var body: some View {
    List {
      Section {
        LabeledContent("Harness", value: subject.harnessName)
        if let name = subject.controller?.selectedModelName ?? subject.session?.configSelections?["model"] {
          LabeledContent("Model", value: name)
        }
      }
      if let session = subject.session {
        if let snapshot = model.snapshot(for: session) {
          usage(snapshot)
        } else {
          ProgressView("Loading usage…")
        }
      } else {
        Text("Session unavailable").foregroundStyle(.secondary)
      }
    }
    .task(id: subject.session) {
      guard let session = subject.session else { return }
      while !Task.isCancelled {
        await model.load(session, client: subject.client, animated: true)
        try? await Task.sleep(for: .seconds(120))
      }
    }
  }

  @ViewBuilder
  private func usage(_ snapshot: WorkspaceInspectorHarnessModel.Snapshot) -> some View {
    if let limits = snapshot.limits {
      Section("Usage") {
        WorkspaceInspectorUsageRows(limits: limits)
      }
    }
    let usage = subject.controller?.model?.usage
    if WorkspaceInspectorContextRows.hasContext(snapshot.context, usage: usage) {
      Section("Context") {
        WorkspaceInspectorContextRows(context: snapshot.context, usage: usage)
      }
    } else if snapshot.limits == nil {
      Text("Usage and context aren’t available for this session.").foregroundStyle(.secondary)
    }
  }
}
