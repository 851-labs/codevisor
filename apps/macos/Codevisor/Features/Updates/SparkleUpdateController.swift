import AppKit
import CodevisorCore
import CodevisorCoreMac
import Foundation
import Sparkle
import os

@MainActor
final class SparkleUpdateController: NSObject, SPUUpdaterDelegate {
  private let model: AppUpdateModel
  private weak var localServer: (any LocalServerControlling)?
  private let serverAgent: MacServerAgentController
  private let instanceLease: AppInstanceLease
  private var updater: SPUUpdater!
  private var driver: HeadlessUserDriver!
  private var updateLeaseHandoff: AppUpdateLeaseHandoff?
  private var pageBetweenApps: Process?
  private var installSessionActive = false
  private var serverPreparedForUpdate = false
  private var installTargetBuild: Int?
  private var progressThrottle = AppUpdateProgressThrottle()
  private let updateGuard = UpdateGuard.live()

  init(
    model: AppUpdateModel,
    localServer: (any LocalServerControlling)?,
    serverAgent: MacServerAgentController,
    instanceLease: AppInstanceLease
  ) {
    self.model = model
    self.localServer = localServer
    self.serverAgent = serverAgent
    self.instanceLease = instanceLease
    super.init()
    driver = HeadlessUserDriver()
    driver.onProgress = { [weak self] progress in
      self?.report(progress)
    }
    updater = SPUUpdater(
      hostBundle: .main,
      applicationBundle: .main,
      userDriver: driver,
      delegate: self
    )
    do {
      try updater.start()
    } catch {
      model.reportFailure(error.localizedDescription)
    }
    updater.automaticallyChecksForUpdates = false
    announceReturn()
    AppUpdateHandoff.enqueueClearStatus()
    AppUpdateHandoff.enqueueChannel(allowsAlpha: model.allowsAlphaUpdates)
    if let feedURL = feedURLString(for: updater) {
      AppUpdateHandoff.enqueueFeedURL(feedURL)
    }
    model.checkHandler = { [weak self] in
      guard let self, !self.updater.sessionInProgress else { return }
      self.updater.checkForUpdateInformation()
    }
    model.installHandler = { [weak self] _ in
      self?.beginInstall()
    }
    model.unattendedInstallHandler = { [weak self] in
      self?.beginInstall()
    }
    model.channelChangeHandler = { [weak self] allowsAlpha in
      AppUpdateHandoff.enqueueChannel(allowsAlpha: allowsAlpha)
      self?.updater.resetUpdateCycle()
    }
  }

  private func announceReturn() {
    guard let reason = updateGuard.claimReturnNotice() else { return }
    let site = DiagnosticSite(file: #fileID, function: #function)
    Diagnostics.capture(ReportedError(site: site, detail: "new version \(reason)", issue: .updateCameBack))
    ErrorReporter.shared.notify(
      "The update didn't work on this Mac",
      message: "The version you had is back, with your data. Codevisor can update again when a newer version is out."
    )
  }

  private func beginInstall() {
    Log.updates.log("install: begin (session in progress: \(self.updater.sessionInProgress))")
    ServerLifecycleLog.default.note("update: install requested")
    installSessionActive = true
    serverPreparedForUpdate = false
    installTargetBuild = nil
    reportProgress("Checking for the update…", stage: .downloading)
    driver.armInstall()
    Task { @MainActor [weak self] in
      for _ in 0..<50 {
        guard let self, self.installSessionActive else { return }
        if !self.updater.sessionInProgress {
          self.updater.checkForUpdates()
          return
        }
        try? await Task.sleep(for: .milliseconds(200))
      }
    }
  }

  private func reportProgress(_ message: String?, fraction: Double? = nil, stage: AppUpdateStage? = nil) {
    progressThrottle.reset()
    publishProgress(message, fraction: fraction, stage: stage)
  }

  private func reportThrottledProgress(_ message: String, fraction: Double?, stage: AppUpdateStage) {
    guard progressThrottle.shouldReport(message: message, fraction: fraction, at: .now) else { return }
    publishProgress(message, fraction: fraction, stage: stage)
  }

  private func publishProgress(_ message: String?, fraction: Double?, stage: AppUpdateStage?) {
    model.reportProgress(message, fraction: fraction, stage: stage)
    guard installSessionActive else { return }
    AppUpdateHandoff.enqueueStatus(
      state: "installing",
      message: message,
      targetVersion: model.availableRelease?.version,
      targetBuildNumber: installTargetBuild,
      progress: model.progress
    )
  }

  private func report(_ progress: HeadlessUserDriver.Progress) {
    switch progress {
    case let .downloading(fraction):
      reportThrottledProgress("Downloading…", fraction: fraction, stage: .downloading)
    case let .extracting(fraction):
      reportThrottledProgress("Preparing…", fraction: fraction, stage: .preparing)
    case .installing:
      reportProgress("Installing…", stage: .restarting)
    }
  }

  private func failInstall(_ message: String) {
    Log.updates.error("install: failed: \(message, privacy: .public)")
    ServerLifecycleLog.default.error("update: install failed: \(message)")
    installSessionActive = false
    serverPreparedForUpdate = false
    installTargetBuild = nil
    updateLeaseHandoff?.cancel()
    updateLeaseHandoff = nil
    pageBetweenApps?.terminate()
    pageBetweenApps = nil
    progressThrottle.reset()
    AppUpdateHandoff.enqueueStatus(state: "failed", message: message)
    model.reportFailure(message)
    Task { @MainActor [weak self] in
      await self?.localServer?.abandonAppUpdate()
    }
  }

  private static func otherRunningInstanceCount() -> Int {
    guard let bundleIdentifier = Bundle.main.bundleIdentifier else { return 0 }
    let ownPid = ProcessInfo.processInfo.processIdentifier
    let ownBundle = Bundle.main.bundleURL.standardizedFileURL
    return NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier)
      .filter { $0.processIdentifier != ownPid }
      .filter { $0.bundleURL?.standardizedFileURL == ownBundle }
      .count
  }

  private func displayedVersion(for item: SUAppcastItem) -> String {
    AppUpdateModel.displayedVersion(
      item.displayVersionString,
      buildNumber: Int(item.versionString),
      usesAlphaChannel: item.channel == "alpha"
    )
  }

  func allowedChannels(for updater: SPUUpdater) -> Set<String> {
    model.allowsAlphaUpdates ? ["alpha"] : []
  }

  func feedURLString(for updater: SPUUpdater) -> String? {
    if let developmentFeedURL = CodevisorAppVariant.developmentSparkleFeedURL {
      return developmentFeedURL
    }
    return "https://updates.codevisor.dev/appcast-arm64.xml"
  }

  func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) {
    let version = displayedVersion(for: item)
    Log.updates.log(
      "check: found \(version, privacy: .public) (\(item.versionString, privacy: .public)), installing: \(self.installSessionActive)"
    )
    let releasePageURL = item.infoURL ?? item.fullReleaseNotesURL ?? item.releaseNotesURL
    model.reportAvailable(version: version, releasePageURL: releasePageURL)
    if installSessionActive {
      installTargetBuild = Int(item.versionString)
      model.reportInstalling(version: version, releasePageURL: releasePageURL)
      reportProgress("Downloading…", stage: .downloading)
      keepThisVersionEarly(beforeInstalling: item)
    }
  }

  func updaterDidNotFindUpdate(_ updater: SPUUpdater, error: Error) {
    if installSessionActive {
      failInstall(
        "This machine's update feed has no newer release. Check its Alpha updates setting."
      )
      return
    }
    model.reportUpToDate()
  }

  func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
    let version = displayedVersion(for: item)
    Log.updates.log("install: Sparkle will install \(version, privacy: .public)")
    ServerLifecycleLog.default.note("update: installing \(version)")
    if installSessionActive {
      installTargetBuild = Int(item.versionString)
      AppUpdateHandoff.enqueueStatus(
        state: "installing",
        targetVersion: version,
        targetBuildNumber: installTargetBuild
      )
    }
    model.reportInstalling(
      version: version,
      releasePageURL: item.infoURL ?? item.fullReleaseNotesURL ?? item.releaseNotesURL
    )
  }

  func updater(_ updater: SPUUpdater, didAbortWithError error: Error) {
    if installSessionActive {
      failInstall(error.localizedDescription)
      return
    }
    if case .checking = model.phase {
      model.reportFailure(error.localizedDescription)
    }
  }

  func updater(
    _ updater: SPUUpdater,
    shouldPostponeRelaunchForUpdate item: SUAppcastItem,
    untilInvokingBlock installHandler: @escaping () -> Void
  ) -> Bool {
    Task { @MainActor [weak self] in
      guard let self else {
        installHandler()
        return
      }
      let isReady = await self.isReadyToRelaunch(for: item)
      guard isReady else { return }
      Log.updates.log("install: server prepared; handing over to Sparkle for the relaunch")
      ServerLifecycleLog.default.note("update: server prepared, Sparkle relaunching the app")
      installHandler()
    }
    return true
  }

  private func isReadyToRelaunch(for item: SUAppcastItem) async -> Bool {
    guard isOnlyInstance(whenOne: "is running", whenMore: "are running") else { return false }
    guard await stopServer() else { return false }
    let hasStarted = "started while preparing the update"
    guard isOnlyInstance(whenOne: hasStarted, whenMore: hasStarted) else { return false }
    guard await keepThisVersion(beforeInstalling: item) else { return false }
    guard handOverLease(to: item) else { return false }
    reportProgress("Restarting…", stage: .restarting)
    await AppUpdateHandoff.flushWrites()
    showPageBetweenApps(beforeInstalling: item)
    return true
  }

  private func showPageBetweenApps(beforeInstalling item: SUAppcastItem) {
    guard UpdateGuard.isRequested(by: item.propertiesDictionary), let window = MainWindowOpener.openMainWindow(),
      window.isVisible, !window.styleMask.contains(.fullScreen)
    else { return }
    let isDark = window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    do {
      pageBetweenApps = try updateGuard.showPage(at: window.frame, isDark: isDark)
    } catch {
      Log.updates.log("install: no page between the apps: \(error.localizedDescription, privacy: .public)")
    }
  }

  private func isOnlyInstance(whenOne: String, whenMore: String) -> Bool {
    let others = Self.otherRunningInstanceCount()
    Log.updates.log("install: relaunch postponed; other instances running: \(others)")
    guard others > 0 else { return true }
    failInstall(
      others == 1
        ? "Another copy of Codevisor \(whenOne). Quit it, then update again."
        : "\(others) other copies of Codevisor \(whenMore). Quit them, then update again."
    )
    return false
  }

  private func stopServer() async -> Bool {
    serverPreparedForUpdate = true
    reportProgress("Waiting for the server…", stage: .stoppingServer)
    let isStopped = await serverAgent.prepareForAppUpdate(localServer: localServer) { [weak self] status in
      self?.reportProgress(status, stage: .stoppingServer)
    }
    if !isStopped {
      failInstall(
        "The Codevisor server could not be stopped safely. Restart Codevisor and try the update again."
      )
    }
    return isStopped
  }

  private func handOverLease(to item: SUAppcastItem) -> Bool {
    do {
      updateLeaseHandoff = try instanceLease.beginUpdateHandoff(targetBundleVersion: item.versionString)
      return true
    } catch {
      failInstall(
        "Codevisor could not protect the app while installing the update: \(error.localizedDescription)"
      )
      return false
    }
  }

  func updater(
    _ updater: SPUUpdater,
    shouldProceedWithUpdate updateItem: SUAppcastItem,
    updateCheck: SPUUpdateCheck
  ) throws {
    if UpdateGuard.isRequested(by: updateItem.propertiesDictionary), !updateGuard.canComeBack {
      Log.updates.log("check: no way back from where this app is, so the next version isn't offered")
      throw UpdateWithoutWayBack()
    }
    guard let build = Int(updateItem.versionString), updateGuard.rulesOut(build) else { return }
    Log.updates.log("check: build \(build) had to give its place back; waiting for a newer one")
    if !installSessionActive { model.reportUpToDate() }
    throw UpdateRuledOut(version: displayedVersion(for: updateItem))
  }

  private func keepThisVersionEarly(beforeInstalling item: SUAppcastItem) {
    guard UpdateGuard.isRequested(by: item.propertiesDictionary), let newBuild = Int(item.versionString),
      let ownBuild
    else { return }
    Task { [updateGuard] in
      do {
        try await updateGuard.keepEarly(from: ownBuild, to: newBuild)
      } catch {
        Log.updates.log("install: no early copy of this version: \(error.localizedDescription, privacy: .public)")
      }
    }
  }

  private var ownBuild: Int? {
    (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String).flatMap(Int.init)
  }

  private func keepThisVersion(beforeInstalling item: SUAppcastItem) async -> Bool {
    guard UpdateGuard.isRequested(by: item.propertiesDictionary) else { return true }
    guard let newBuild = Int(item.versionString), let oldBuild = ownBuild else {
      failInstall("This update has no build number.")
      return false
    }
    do {
      try await updateGuard.prepare(from: oldBuild, to: newBuild)
      ServerLifecycleLog.default.note("update: this version is kept; the guard follows build \(newBuild)")
      return true
    } catch {
      failInstall(error.localizedDescription)
      return false
    }
  }
}

private struct UpdateRuledOut: LocalizedError {
  let version: String

  var errorDescription: String? {
    "Codevisor \(version) did not work on this Mac. It can update again when a newer version is out."
  }
}

private struct UpdateWithoutWayBack: LocalizedError {
  var errorDescription: String? {
    "Codevisor could not go back from the next version here, because only an administrator can replace it. Move it to the Applications folder in your home folder, then update again."
  }
}
