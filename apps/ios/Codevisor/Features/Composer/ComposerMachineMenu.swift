import CodevisorCore
import CodevisorUI
import SwiftUI
import UIKit

struct ComposerMachineMenu: UIViewRepresentable {
  var identifier = "newChat.machinePicker"
  let machineName: String
  let machines: [CodevisorMachine]
  let selectedServerId: String
  let readyMachineIds: Set<String>
  let sandboxChoices: [SandboxProfileChoice]
  let selectedProfileId: String?
  let onMachine: (CodevisorMachine) -> Void
  let onSandbox: (SandboxProfileChoice) -> Void
  let onManageMachines: () -> Void
  let onManageSandboxes: () -> Void

  final class Coordinator {
    var latest: ComposerMachineMenu

    init(_ menu: ComposerMachineMenu) {
      latest = menu
    }
  }

  func makeCoordinator() -> Coordinator {
    Coordinator(self)
  }

  func makeUIView(context: Context) -> UIButton {
    let button = UIButton(type: .system)
    button.showsMenuAsPrimaryAction = true
    button.preferredMenuElementOrder = .fixed
    button.accessibilityLabel = "Machine"
    button.accessibilityIdentifier = identifier
    button.menu = menuBuiltWhenOpened(from: context.coordinator)
    return button
  }

  func updateUIView(_ button: UIButton, context: Context) {
    context.coordinator.latest = self
    button.isEnabled = context.environment.isEnabled
    button.accessibilityValue = machineName
  }

  private func menuBuiltWhenOpened(from coordinator: Coordinator) -> UIMenu {
    let sections = UIDeferredMenuElement.uncached { provide in
      provide(coordinator.latest.sections)
    }
    return UIMenu(children: [sections])
  }

  private var sections: [UIMenuElement] {
    [
      managementMenu,
      UIMenu(options: [.displayInline, .singleSelection], children: machineActions),
      UIMenu(options: .displayInline, children: sandboxActions),
    ]
  }

  private var managementMenu: UIMenu {
    let machines = UIAction(title: "Manage Machines…", image: UIImage(systemName: "gearshape")) { _ in
      onManageMachines()
    }
    let sandboxes = UIAction(title: "Manage Sandboxes…", image: UIImage(systemName: "shippingbox")) { _ in
      onManageSandboxes()
    }
    let menu = UIMenu(options: .displayInline, children: [machines, sandboxes])
    let preferences = UIMenuDisplayPreferences()
    preferences.maximumNumberOfTitleLines = 1
    menu.displayPreferences = preferences
    return menu
  }

  private var machineActions: [UIAction] {
    machines.map { machine in
      UIAction(
        title: machine.name,
        image: UIImage(systemName: machine.icon.systemImage),
        attributes: readyMachineIds.contains(machine.id) ? [] : .disabled,
        state: selectedProfileId == nil && machine.id == selectedServerId ? .on : .off
      ) { _ in
        onMachine(machine)
      }
    }
  }

  private var sandboxActions: [UIAction] {
    sandboxChoices.map { choice in
      UIAction(
        title: choice.target.profileName,
        subtitle: Self.subtitle(for: choice.availability),
        image: CodevisorSymbol.sandboxVendorImage(choice.target.vendorId),
        state: choice.id == selectedProfileId ? .on : .off
      ) { _ in
        onSandbox(choice)
      }
    }
  }

  private static func subtitle(for availability: SandboxProfileAvailability) -> String? {
    guard case .full = availability else { return nil }
    return "Full"
  }
}
