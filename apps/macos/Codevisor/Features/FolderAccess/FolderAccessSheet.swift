import CodevisorClient
import CodevisorCore
import CodevisorUI
import SwiftUI

struct FolderAccessSheet: View {
  let folder: ServerFirstRunFolder
  let folders: FirstRunFolderAccess

  var body: some View {
    SetupSheetLayout(header: header) {
      if isAnswering { FolderAccessWaiting() }
    } footer: {
      Group {
        Button("Not Now") { answer(allow: false) }
          .keyboardShortcut(.cancelAction)
        Spacer()
        FolderAccessStepDots(folders: folders)
        Spacer()
        SheetPrimaryButton("Allow") { answer(allow: true) }
      }
      .disabled(isAnswering)
    }
    .animation(.snappy(duration: 0.2), value: isAnswering)
    .interactiveDismissDisabled()
  }

  private var header: SetupSheetHeader {
    SetupSheetHeader(
      symbol: folder.id.hasPrefix("volume:") ? "externaldrive" : "folder",
      title: "Add Projects from \(folder.name)?",
      subtitle: FolderAccessProjectList.question(projects: folder.projects, folderPath: folder.path)
    )
  }

  private var isAnswering: Bool {
    folders.answeringId == folder.id
  }

  private func answer(allow: Bool) {
    Task { await folders.answer(folder, allow: allow) }
  }
}
