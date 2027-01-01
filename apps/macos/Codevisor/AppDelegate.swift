import AppKit
import CodevisorCore
import CodevisorCoreMac
import CodevisorUI
import os

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
  var settings: AppSettingsModel?
  var appUpdate: AppUpdateModel?

  private(set) var appInstanceLease: AppInstanceLease?

  private var skipsNextConfirmation = false
  private let menuBarDockIcon = MenuBarDockIcon()
  private var hasFinishedLaunching = false

  private(set) static weak var current: AppDelegate?

  override init() {
    super.init()
    Self.current = self
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    hasFinishedLaunching = true
    guard appInstanceLease != nil else { return }
    DeviceDataDeletion.finishIfPending()
    Task { @MainActor in await AppRuntime.shared.startIfNeeded() }
  }

  func applicationWillFinishLaunching(_ notification: Notification) {
    LaunchTimeline.shared.mark(.appStarted)
    NSWindow.allowsAutomaticWindowTabbing = false
    CVChromiumView.profilesRoot = CodevisorAppVariant.developmentBrowserProfilesURL?.path
    guard !AppPreview.hasOwnEnvironment else { return }
    if MenuBarMode.isEnabled { menuBarDockIcon.start() }
    let scope = AppInstanceLease.Scope.current()
    do {
      if let lease = try AppInstanceLease.acquireDefault(for: scope) {
        if scope.coversEveryCopy, let older = instanceStillRunningAfterWaiting(in: scope) {
          Log.updates.log("launch: a copy of this app from before the shared lock is running; activating it")
          _ = older.activate(options: [.activateAllWindows])
          NSApp.terminate(nil)
          return
        }
        appInstanceLease = lease
        return
      }

      if activateExistingInstance(in: scope) {
        Log.updates.log("launch: another instance is running; activating it")
        NSApp.terminate(nil)
        return
      }
      if let lease = try AppInstanceLease.acquireDefault(for: scope, waitFor: 5) {
        appInstanceLease = lease
        return
      }

      Log.updates.fault("launch: instance lease remained locked without a visible owner")
      _ = activateExistingInstance(in: scope)
      NSApp.terminate(nil)
    } catch {
      Log.updates.fault("launch: could not acquire the app instance lease: \(error)")
      NSApp.terminate(nil)
    }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    guard MenuBarMode.isEnabled else { return true }

    if hasFinishedLaunching { MainWindowOpener.shared.show() }
    return false
  }

  private func instanceStillRunningAfterWaiting(in scope: AppInstanceLease.Scope) -> NSRunningApplication? {
    while let other = scope.otherRunningInstance() {
      guard AppInstanceLease.exits({ AppInstanceLease.Scope.isRunning(other) }) else { return other }
    }
    return nil
  }

  private func activateExistingInstance(in scope: AppInstanceLease.Scope) -> Bool {
    guard let existing = scope.otherRunningInstance() else { return false }

    _ = existing.activate(options: [.activateAllWindows])
    return true
  }

  func terminateWithoutConfirmation() {
    skipsNextConfirmation = true
    NSApp.terminate(nil)
  }

  private var pendingQuitWindow: NSWindow?
  private var chromiumShutdownComplete = false
  private var chromiumShutdownInProgress = false

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if chromiumShutdownComplete { return .terminateNow }
    if chromiumShutdownInProgress { return .terminateCancel }
    if CVChromiumIsPumping() {
      sender.perform(#selector(NSApplication.terminate(_:)), with: nil, afterDelay: 0)
      return .terminateCancel
    }
    let skip = skipsNextConfirmation || Self.isQuitAppleEvent || CodevisorAppVariant.isDevelopment
    skipsNextConfirmation = false
    guard !skip, let settings, settings.shouldConfirmBeforeQuitting else { return terminateAfterBrowsers() }
    if appUpdate?.isUpdating == true { return terminateAfterBrowsers() }
    if let pendingQuitWindow {
      pendingQuitWindow.makeKeyAndOrderFront(nil)
      return .terminateCancel
    }
    let alert = Self.makeQuitAlert()
    NSApp.activate()
    guard let window = Self.quitAlertHost() else {
      return Self.recordQuit(alert, response: alert.runModal(), settings: settings)
        ? terminateAfterBrowsers() : .terminateCancel
    }
    pendingQuitWindow = window
    window.makeKeyAndOrderFront(nil)
    alert.beginSheetModal(for: window) { [weak self] response in
      self?.pendingQuitWindow = nil
      guard Self.recordQuit(alert, response: response, settings: settings) else {
        NSApp.reply(toApplicationShouldTerminate: false)
        return
      }
      self?.shutDownBrowsersThenReply()
    }
    return .terminateLater
  }

  private func terminateAfterBrowsers() -> NSApplication.TerminateReply {
    shutDownBrowsersThenReply()
    return .terminateLater
  }

  private func shutDownBrowsersThenReply() {
    chromiumShutdownInProgress = true
    AppRuntime.shared.screenSharing?.shutdown()
    BrowserPageClosing.shared.appWillClosePages()
    DispatchQueue.main.async {
      CVShutdownChromium {
        self.chromiumShutdownComplete = true
        NSApp.reply(toApplicationShouldTerminate: true)
      }
    }
  }

  private static var isQuitAppleEvent: Bool {
    guard let event = NSAppleEventManager.shared().currentAppleEvent else { return false }
    return event.eventClass == AEEventClass(kCoreEventClass) && event.eventID == AEEventID(kAEQuitApplication)
  }

  private static func quitAlertHost() -> NSWindow? {
    let candidates = [NSApp.keyWindow, NSApp.mainWindow].compactMap { $0 } + NSApp.orderedWindows
    return candidates.first { window in
      window.isVisible && !window.isMiniaturized && window.styleMask.contains(.titled)
        && !(window is NSPanel)
    }
  }

  private static func makeQuitAlert() -> NSAlert {
    let alert = NSAlert()
    alert.messageText = "Are you sure you want to quit?"
    alert.alertStyle = .warning
    alert.showsSuppressionButton = true
    alert.suppressionButton?.title = "Do not ask me again"
    alert.addButton(withTitle: "Quit")
    alert.addButton(withTitle: "Cancel")
    return alert
  }

  private static func recordQuit(
    _ alert: NSAlert,
    response: NSApplication.ModalResponse,
    settings: AppSettingsModel
  ) -> Bool {
    guard response == .alertFirstButtonReturn else { return false }
    if alert.suppressionButton?.state == .on {
      settings.setConfirmBeforeQuitting(false)
    }
    return true
  }
}
