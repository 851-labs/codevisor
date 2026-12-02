import CodevisorUI

struct WorkspaceRowActions {
  let pin: WorkspacePin?
  let rename: () -> Void
  let archive: () -> Void
  var archiveShortcut: ShortcutID? = nil
  var sectionMenu: MoveToSectionMenu? = nil
  var noun = "workspace"

  func renaming(after action: @escaping () -> Void) -> WorkspaceRowActions {
    WorkspaceRowActions(
      pin: pin,
      rename: {
        action()
        rename()
      },
      archive: archive, archiveShortcut: archiveShortcut, sectionMenu: sectionMenu, noun: noun)
  }
}
