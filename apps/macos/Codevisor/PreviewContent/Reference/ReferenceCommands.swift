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

    private func visibleView<T: NSView>(_ type: T.Type, matching matches: (T) -> Bool = { _ in true }) -> T? {
      func descendant(in view: NSView) -> T? {
        if view.isHiddenOrHasHiddenAncestor { return nil }
        if let result = view as? T, !result.visibleRect.isEmpty, matches(result) { return result }
        for subview in view.subviews {
          if let result = descendant(in: subview) { return result }
        }
        return nil
      }
      for window in NSApp.windows where window.isVisible {
        if let root = window.contentView, let match = descendant(in: root) { return match }
      }
      return nil
    }

    private func transcript(_ command: String, value: String) {
      switch command {
      case "find":
        guard let model = visibleView(VirtualizedTranscriptScrollView.self)?.find.model else { return }
        model.present()
        model.updateQuery(value)
      case "older":
        guard
          let view = visibleView(
            VirtualizedTranscriptScrollView.self,
            matching: { $0.sessionController?.serverSession?.id.uuidString == value }),
          let controller = view.sessionController
        else { return }
        view.scrollAsUserInput(toTop: 0)
        Task { _ = await controller.loadOlderHistory() }
      case "draft":
        let focused = NSApp.windows.filter(\.isVisible).compactMap { $0.firstResponder as? SubmittingTextView }.first
        guard let composer = focused ?? visibleView(SubmittingTextView.self) else { return }
        composer.replaceAsUndoableEdit(NSRange(location: 0, length: composer.string.utf16.count), with: value)
      default: break
      }
    }

    private func openThread(of value: String) {
      if let bot = environment.bots.bots.first(where: { $0.name == value }) {
        Task { [environment] in
          await environment.botThreads.refreshThreads(of: bot)
          if let thread = environment.botThreads.threads(of: bot).first {
            await environment.botThreads.open(thread.threadId, of: bot)
          }
        }
      }
    }

    private func run(_ command: String) {
      let words = command.split(separator: " ", maxSplits: 1).map(String.init)
      let value = words.count > 1 ? words[1] : ""
      switch words.first {
      case "find", "older", "draft": transcript(words[0], value: value)
      case "prompt": ReferenceSheetState.shared.prompt = ReferencePrompt(rawValue: value)
      case "palette":
        let root = RootSidebarActions(newChat: {}, newBot: {}, editBot: { _ in })
        let catalog = CommandPaletteCatalog(root: root, openSettings: {})
        ReferenceSheetState.shared.palette.toggle(catalog.sections, in: nil)
      case "mention": environment.feed.draft().text = "@"
      case "post":
        if let thread = environment.feed.threads.first(where: { $0.root.media.count == 2 }) {
          environment.feed.openThread = FeedThreadTarget(thread)
        }
      case "split": ReferenceSplits.prepare(value, in: environment)
      case "computeruse": ReferenceSheetState.shared.computerUse = true
      case "botthread": openThread(of: value)
      case "boteditor":
        if let bot = environment.bots.bots.first(where: { $0.name == value }) {
          ReferenceSheetState.shared.botEditor = .edit(bot)
        }
      case "newproject": ReferenceSheetState.shared.showNewProject = true
      case "check": ReferenceWindows.checkWindows()
      case "sheet": ReferenceSheetState.shared.selection = ReferenceSheet(rawValue: value)
      case "catalog": SettingsRouter.shared.panePath = [.pluginCatalog]
      case "plugin": SettingsRouter.shared.panePath = [.plugin(value)]
      case "profile": SettingsRouter.shared.panePath = [.sandbox(.editProfile(profileId: value))]
      case "accounts": SettingsRouter.shared.showHarnessAccounts(machineId: "cloud:this-mac", harnessId: value)
      case "alignsettings": ReferenceWindows.alignSettings()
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
