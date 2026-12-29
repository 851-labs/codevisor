import Autocomplete
import CodevisorCore
import CodevisorUI
import SwiftUI

enum MachinePickerTarget: Hashable {
  case machine(CodevisorMachine.ID)
  case sandbox(String)

  private static let sandboxFavoritePrefix = "sandbox:"

  init(favoriteID: String) {
    if favoriteID.hasPrefix(Self.sandboxFavoritePrefix) {
      self = .sandbox(String(favoriteID.dropFirst(Self.sandboxFavoritePrefix.count)))
    } else {
      self = .machine(favoriteID)
    }
  }

  var favoriteID: String {
    switch self {
    case let .machine(id): id
    case let .sandbox(profileId): Self.sandboxFavoritePrefix + profileId
    }
  }
}

struct MachineRunPicker: View {
  let controller: MachineController
  let machines: [CodevisorMachine]
  let selectedMachine: CodevisorMachine?
  let sandboxChoices: [SandboxProfileChoice]
  let sandbox: SandboxTarget?
  let isChecking: Bool
  @Binding var selection: MachinePickerTarget

  @ClientPreference("composer.favoriteMachines", default: [])
  private var favoriteMachineIDs: [String]
  @Environment(\.openSettings) private var openSettings

  var body: some View {
    let chipText = sandbox?.profileName ?? selectedMachine?.name ?? "Choose sandbox"
    return RunPickerMenu(
      chipText: chipText,
      chipIcon: sandbox.map { CodevisorSymbol.sandboxVendor($0.vendorId) }
        ?? Image(systemName: (selectedMachine?.icon ?? .fallback).systemImage),
      isBusy: isChecking
    ) {
      Autocomplete.Picker("Machines", selection: $selection) {
        for machine in machines {
          Autocomplete.Choice(machine.name, value: MachinePickerTarget.machine(machine.id)) {
            if case .waiting = controller.availability(for: machine.id) {
              ProgressView().controlSize(.small)
            } else {
              Image(systemName: machine.icon.systemImage)
            }
          } label: {
            Text(machine.name)
          }
          .disabled(controller.availability(for: machine.id) != .ready)
        }
      }
      .favorites(machineFavorites)
      .labelsHidden()
      if !sandboxChoices.isEmpty {
        Autocomplete.Picker("Sandboxes", selection: $selection) {
          for choice in sandboxChoices {
            sandboxChoice(choice)
          }
        }
        .favorites(machineFavorites)
        .labelsHidden()
      }
      machinePickerFooter
    }
    .autocompleteSearchLabel("Search machines")
    .autocompleteEmptyMessage("No matching machines")
    .accessibilityLabel("Machine")
    .accessibilityValue(chipText)
  }

  private var machinePickerFooter: Autocomplete.Footer {
    Autocomplete.Footer(id: "actions") {
      Autocomplete.Action("Manage Machines…", systemImage: "gearshape.fill") {
        SettingsRouter.shared.showMachines()
        openSettings()
      }
      .help("Open Machine Settings")
      Autocomplete.Action("Manage Sandboxes…", systemImage: "shippingbox.fill") {
        SettingsRouter.shared.showSandboxes()
        openSettings()
      }
      .help("Open Sandbox Settings")
    }
  }

  private func sandboxChoice(_ choice: SandboxProfileChoice) -> Autocomplete.Choice<MachinePickerTarget> {
    Autocomplete.Choice(choice.target.profileName, value: MachinePickerTarget.sandbox(choice.id)) {
      CodevisorSymbol.sandboxVendor(choice.target.vendorId)
    } label: {
      SandboxChoiceLabel(choice: choice)
    }
    .help(sandboxChoiceHelp(choice))
  }

  private func sandboxChoiceHelp(_ choice: SandboxProfileChoice) -> String {
    switch choice.availability {
    case .checking: "Checking whether \(choice.target.profileName) can start"
    case .available: "Start a new sandbox from this profile"
    case let .unavailable(reason): reason
    case let .full(reason): "\(choice.target.profileName) is full. \(reason)."
    }
  }

  private var machineFavorites: Binding<[MachinePickerTarget]> {
    Binding(
      get: { favoriteMachineIDs.map(MachinePickerTarget.init(favoriteID:)) },
      set: { favoriteMachineIDs = $0.map(\.favoriteID) }
    )
  }
}
