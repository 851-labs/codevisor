import CodevisorCore
import CodevisorUI
import SwiftUI

struct ChatInspectorHarness: View {
  private struct Load: Equatable {
    let session: ChatSession?
    let repeats: Bool
  }

  let subject: ChatInspectorSubject
  let isActive: Bool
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
    .task(id: Load(session: subject.session, repeats: isActive)) {
      guard let session = subject.session, isActive || model.snapshot(for: session) == nil else { return }
      await model.load(session, client: subject.client, animated: true)
      while isActive, (try? await Task.sleep(for: .seconds(120))) != nil {
        await model.load(session, client: subject.client, animated: true)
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
