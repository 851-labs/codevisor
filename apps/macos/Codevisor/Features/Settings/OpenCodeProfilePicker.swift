import CodevisorCore
import SwiftUI

struct OpenCodeProfilePicker: View {
  let profiles: [ServerHarnessAccount]
  let selected: ServerHarnessAccount
  let isWorking: Bool
  let name: (ServerHarnessAccount) -> String
  let onSelect: (ServerHarnessAccount) -> Void
  let onNew: () -> Void
  let onRename: (ServerHarnessAccount) -> Void
  let onRemove: (ServerHarnessAccount) -> Void

  var body: some View {
    Section {
      Picker("Profile", selection: choice) {
        ForEach(profiles) { profile in
          Text(name(profile)).tag(Choice.profile(profile.id))
        }
        Divider()
        Text("New Profile…").tag(Choice.newProfile)
        if isManaged {
          Text("Rename “\(name(selected))”…").tag(Choice.rename)
          Text("Remove “\(name(selected))”…").tag(Choice.remove)
        }
      }
      .disabled(isWorking)
    }
  }

  private var isManaged: Bool { selected.profileKind == "managed" }

  private var choice: Binding<Choice> {
    Binding(get: { .profile(selected.id) }, set: choose)
  }

  private func choose(_ choice: Choice) {
    switch choice {
    case .profile(let id):
      guard let profile = profiles.first(where: { $0.id == id }) else { return }
      onSelect(profile)
    case .newProfile: onNew()
    case .rename: onRename(selected)
    case .remove: onRemove(selected)
    }
  }

  private enum Choice: Hashable {
    case profile(String)
    case newProfile
    case rename
    case remove
  }
}
