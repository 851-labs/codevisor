import AuthenticationServices
import CodevisorCore
import CodevisorUI
import SwiftUI
import os

enum SettingsDestination: Hashable, Identifiable {
  case root
  case section(String)
  case machines(focusedMachineID: String?)
  case sandbox(SandboxSettingsPage)

  var id: String {
    switch self {
    case .root:
      "root"
    case .section(let section):
      section
    case let .machines(machineID):
      "machines:\(machineID ?? "all")"
    case let .sandbox(page):
      "sandbox:\(page)"
    }
  }
}

struct SettingsSheet: View {
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Environment(\.horizontalSizeClass) private var horizontalSizeClass
  @State private var path: [SettingsDestination]
  @State private var selection: SettingsDestination?
  @State private var detailPath: [SettingsDestination] = []
  @State private var showsEmailFallback = false
  var onSectionChange: ((String) -> Void)?

  private static let supportEmail = "hello@codevisor.dev"

  private var appVersion: String {
    let version = AppUpdateModel.bundleVersion()
    guard let buildNumber = AppUpdateModel.bundleBuildNumber() else { return version }
    return "\(version) (\(buildNumber))"
  }

  static let clientSections = [
    "root", "account", "machines", "projects", "sandboxes", "general", "updates", "privacy", "agents", "plugins",
    "skills",
  ]

  init(initialDestination: SettingsDestination = .root, onSectionChange: ((String) -> Void)? = nil) {
    self.onSectionChange = onSectionChange
    switch initialDestination {
    case .root:
      _path = State(initialValue: [])
      _selection = State(initialValue: .section("account"))
    case .machines, .section:
      _path = State(initialValue: [initialDestination])
      _selection = State(initialValue: initialDestination)
    case .sandbox:
      _path = State(initialValue: [.section("sandboxes"), initialDestination])
      _selection = State(initialValue: .section("sandboxes"))
    }
  }

  var body: some View {
    Group {
      if horizontalSizeClass == .regular {
        splitSettings
      } else {
        stackSettings
      }
    }
    .alert("Can’t Open Email", isPresented: $showsEmailFallback) {
      Button("Copy Email Address") {
        UIPasteboard.general.string = Self.supportEmail
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Email us at \(Self.supportEmail). Copy the address to use it in your preferred email app.")
    }
    .onChange(of: currentDestination, initial: true) { _, destination in
      let section: String
      switch destination {
      case .section(let value): section = value
      case .machines: section = "machines"
      case .sandbox: section = "sandboxes"
      default: section = "root"
      }
      onSectionChange?(section)
    }
    .presentationSizing(.page)
    .presentationDragIndicator(.visible)
  }

  private var currentDestination: SettingsDestination? {
    horizontalSizeClass == .regular ? selectedDetail : path.last
  }

  private var selectedDetail: SettingsDestination {
    selection ?? .section("account")
  }

  private var stackSettings: some View {
    NavigationStack(path: $path) {
      List { settingsSections }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { doneButton }
        .navigationDestination(for: SettingsDestination.self) { destination in
          destinationScreen(destination)
        }
    }
  }

  private var splitSettings: some View {
    NavigationSplitView {
      List(selection: $selection) { settingsSections }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
    } detail: {
      NavigationStack(path: $detailPath) {
        destinationScreen(selectedDetail)
          .toolbar { doneButton }
          .navigationDestination(for: SettingsDestination.self) { destination in
            destinationScreen(destination)
          }
      }
      .id(selectedDetail)
      .onChange(of: selectedDetail) { _, _ in detailPath = [] }
    }
    .navigationSplitViewStyle(.balanced)
  }

  private var doneButton: some ToolbarContent {
    ToolbarItem(placement: .confirmationAction) {
      Button("Done") { dismiss() }
    }
  }

  @ViewBuilder
  private func destinationScreen(_ destination: SettingsDestination) -> some View {
    switch destination {
    case .root:
      EmptyView()
    case .section(let section):
      clientSection(section)
    case let .machines(focusedMachineID):
      MachinesSettingsScreen(focusedMachineID: focusedMachineID)
    case let .sandbox(page):
      SandboxSettingsPageView(
        page: page, model: environment.sandboxSettings, client: sandboxClient, navigate: navigateSandboxes)
    }
  }

  private var sandboxClient: any SandboxClienting {
    environment.sandboxClient(onMachine: SandboxesSettingsScreen.machineId(in: environment.machines))
  }

  private func navigateSandboxes(_ navigation: SandboxSettingsNavigation) {
    if horizontalSizeClass == .regular {
      detailPath = navigation.applied(
        to: detailPath, route: SettingsDestination.sandbox, isSandboxPage: Self.isSandboxPage)
    } else {
      path = navigation.applied(to: path, route: SettingsDestination.sandbox, isSandboxPage: Self.isSandboxPage)
    }
  }

  private static func isSandboxPage(_ destination: SettingsDestination) -> Bool {
    if case .sandbox = destination { return true }
    return false
  }

  @ViewBuilder
  private var settingsSections: some View {
    Section {
      NavigationLink(value: SettingsDestination.section("account")) {
        sectionLabel("Account", icon: .account)
      }
      NavigationLink(value: SettingsDestination.machines(focusedMachineID: nil)) {
        sectionLabel("Machines", icon: .machines)
      }
      NavigationLink(value: SettingsDestination.section("projects")) {
        sectionLabel("Projects", icon: .projects)
      }
      NavigationLink(value: SettingsDestination.section("sandboxes")) {
        sectionLabel("Sandboxes", icon: .sandboxes)
          .badge(environment.sandboxSettings.enablementBadge(environment.configSync))
      }
    }
    Section {
      NavigationLink(value: SettingsDestination.section("general")) {
        sectionLabel("General", icon: .general)
      }
      NavigationLink(value: SettingsDestination.section("updates")) {
        sectionLabel("Updates", icon: .updates)
          .badge(environment.updateCenter.availableCount)
      }
      NavigationLink(value: SettingsDestination.section("privacy")) {
        sectionLabel("Privacy & Data", icon: .privacy)
      }
    }
    Section {
      NavigationLink(value: SettingsDestination.section("agents")) {
        sectionLabel("Harnesses", icon: .harnesses)
      }
      NavigationLink(value: SettingsDestination.section("plugins")) {
        sectionLabel("Plugins", icon: .plugins)
      }
      NavigationLink(value: SettingsDestination.section("skills")) {
        sectionLabel("Skills", icon: .skills)
      }
    }
    Section {
      Button {
        openURL(URL(string: "mailto:\(Self.supportEmail)?subject=Codevisor%20iOS%20Support")!) {
          accepted in
          showsEmailFallback = !accepted
        }
      } label: {
        externalLinkLabel("Contact Support", systemImage: "envelope")
      }
      .accessibilityIdentifier("settings.contactSupport")
      .accessibilityHint("Opens your email app")
      .contextMenu {
        Button("Copy Email Address", systemImage: "doc.on.doc") {
          UIPasteboard.general.string = Self.supportEmail
        }
      }
      Link(destination: URL(string: "https://www.codevisor.dev/terms")!) {
        externalLinkLabel("Terms of Use", systemImage: "doc.text")
      }
      .accessibilityIdentifier("settings.termsOfUse")
      .accessibilityHint("Opens in your browser")
      Link(destination: AIDataSharingConsent.privacyPolicyURL) {
        externalLinkLabel("Privacy Policy", systemImage: "hand.raised")
      }
      .accessibilityIdentifier("settings.privacyPolicy")
      .accessibilityHint("Opens in your browser")
    } footer: {
      Text(appVersion)
        .font(.footnote)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.top, 12)
        .accessibilityIdentifier("settings.appVersion")
    }
  }

  private func sectionLabel(_ title: LocalizedStringKey, icon: SettingsSectionIcon) -> some View {
    Label {
      Text(title)
        .foregroundStyle(.primary)
    } icon: {
      SettingsIconTile(icon, size: 29)
    }
  }

  private func settingsLabel(_ title: LocalizedStringKey, systemImage: String) -> some View {
    Label {
      Text(title)
        .foregroundStyle(.primary)
    } icon: {
      Image(systemName: systemImage)
        .foregroundStyle(.secondary)
    }
  }

  private func externalLinkLabel(_ title: LocalizedStringKey, systemImage: String) -> some View {
    HStack {
      settingsLabel(title, systemImage: systemImage)
      Spacer()
      Image(systemName: "arrow.up.right")
        .font(.footnote.weight(.semibold))
        .foregroundStyle(.tertiary)
        .accessibilityHidden(true)
    }
  }

  @ViewBuilder
  private func clientSection(_ section: String) -> some View {
    switch section {
    case "account": CloudAccountScreen()
    case "sandboxes": SandboxesSettingsScreen(model: environment.sandboxSettings, navigate: navigateSandboxes)
    case "projects": ProjectsSettingsScreen()
    case "general": GeneralSettingsScreen()
    case "updates": UpdatesSettingsScreen()
    case "privacy": PrivacyDataSettingsScreen(dismissSettings: { dismiss() })
    case "agents": HarnessesSettingsScreen()
    case "skills": SkillsSettingsScreen()
    case "plugins": McpSettingsScreen()
    default: EmptyView()
    }
  }

}
