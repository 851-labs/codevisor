#if DEBUG
  import CodevisorCore
  import Foundation

  @MainActor
  enum ReferenceSplits {
    static func prepare(_ kind: String, in environment: AppEnvironment) {
      let repository = environment.workspaces
      let session =
        kind == "bot"
        ? environment.bots.bots.first(where: { $0.name == "Pixel" })?.sessionId
        : UUID(uuidString: "00000000-0000-0000-0000-000000000111")
      guard let session, let id = repository.workspaceId(forSession: session),
        var workspace = repository.workspace(id: id)
      else { return }
      let panes = workspace.centerTabs.flatMap { $0.root.allGroups.flatMap { $0.state.panes } }
      guard let chat = panes.first(where: { $0.chatSessionId == session }) else { return }
      let folder = workspace.rootDirectory ?? "/sample/orchard"
      let file = PaneDescriptorState(
        id: UUID(), kind: .document, name: "picker.ts", terminalKey: "",
        documentPath: folder + "/src/picker.ts")
      let terminal =
        panes.first(where: { $0.kind == .terminal })
        ?? PaneDescriptorState(
          id: UUID(), kind: .terminal, name: "Terminal", terminalKey: "picker")
      func leaf(_ pane: PaneDescriptorState) -> SplitNode {
        .leaf(PaneGroupState(panes: [pane], selectedPaneId: pane.id))
      }
      if kind == "removed" {
        var missing = chat
        missing.chatSessionId = UUID()
        let tab = WorkspaceTab(root: leaf(missing))
        workspace.centerTabs = [tab]
        workspace.selectedCenterTabId = tab.id
        repository.save(workspace)
        return
      }
      let right: SplitNode =
        kind == "three"
        ? .split(
          orientation: .vertical,
          children: [
            SplitChild(fraction: 0.5, node: leaf(file)), SplitChild(fraction: 0.5, node: leaf(terminal)),
          ]) : leaf(file)
      let tab = WorkspaceTab(
        root: .split(
          orientation: .horizontal,
          children: [
            SplitChild(fraction: 0.5, node: leaf(chat)), SplitChild(fraction: 0.5, node: right),
          ]))
      workspace.centerTabs = [tab]
      workspace.selectedCenterTabId = tab.id
      repository.save(workspace)
    }
  }
#endif
