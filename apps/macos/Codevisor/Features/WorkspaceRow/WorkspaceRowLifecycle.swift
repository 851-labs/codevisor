enum WorkspaceRowLifecycle {
  case active(WorkspaceRowActions)
  case fixed
  case removable(onRemove: () -> Void)
  case archived(onRestore: () -> Void)

  var isArchived: Bool {
    if case .archived = self { return true }
    return false
  }
}
