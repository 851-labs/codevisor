#if DEBUG
  import ACPKit
  import AppKit
  import CodevisorCore
  import CodevisorUI

  @MainActor
  final class ReferenceCommands {
    private let environment: AppEnvironment
    private let openSettings: () -> Void
    private var observer: (any NSObjectProtocol)?

    init(environment: AppEnvironment, openSettings: @escaping () -> Void) {
      self.environment = environment
      self.openSettings = openSettings
      let name = Notification.Name("codevisor.reference.\(ProcessInfo.processInfo.processIdentifier)")
      observer = DistributedNotificationCenter.default().addObserver(forName: name, object: nil, queue: .main) {
        [weak self] note in
        let command = note.object as? String ?? ""
        MainActor.assumeIsolated { self?.run(command) }
      }
    }

    private func run(_ command: String) {
      let words = command.split(separator: " ", maxSplits: 1).map(String.init)
      let value = words.count > 1 ? words[1] : ""
      switch words.first {
      case "check": ReferenceWindows.checkWindows()
      case "sheet": ReferenceSheetState.shared.selection = ReferenceSheet(rawValue: value)
      case "catalog": SettingsRouter.shared.panePath = [.pluginCatalog]
      case "plugin": SettingsRouter.shared.panePath = [.plugin(value)]
      case "profile": SettingsRouter.shared.panePath = [.sandbox(.editProfile(profileId: value))]
      case "accounts": SettingsRouter.shared.showHarnessAccounts(machineId: "cloud:this-mac", harnessId: value)
      case "settings":
        guard let tab = SettingsTab(rawValue: value) else { return }
        SettingsRouter.shared.panePath = []
        SettingsRouter.shared.selectedTab = tab
        openSettings()
      case "chat":
        let parts = value.split(separator: " ").map(String.init)
        NotificationCenter.default.post(
          name: .codevisorOpenChatNotification, object: nil, userInfo: ["serverId": parts[0], "sessionId": parts[1]])
      case "prefer":
        let parts = value.split(separator: " ", maxSplits: 1).map(String.init)
        guard let wanted = try? JSONDecoder().decode(JSONValue.self, from: Data(parts[1].utf8)) else { return }
        ClientPreferences.shared.set(wanted, forKey: parts[0])
      case "disconnect": ReferenceEnvironment.disconnect(value, in: environment)
      case "size":
        let size = value.split(separator: "x").compactMap { Double($0) }
        ReferenceWindows.resize(to: NSSize(width: size[0], height: size[1]))
      default: break
      }
    }
  }
#endif
