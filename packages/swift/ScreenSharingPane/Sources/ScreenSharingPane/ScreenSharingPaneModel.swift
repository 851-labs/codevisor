import CodevisorClient
import CodevisorCore
import CoreGraphics
import Foundation
import Observation
import ScreenSharing
import ScreenSharingConnection
import ScreenSharingV2

@MainActor
@Observable
public final class ScreenSharingPaneModel {
  public var keyboardShown = false
  public var connectionDetailsShown = false
  public private(set) var modifiers: ScreenSharingModifiers = []
  public let machineName: String

  private(set) var viewed: ScreenSharingViewedSession?

  @ObservationIgnored private let connection: ScreenSharingConnection
  @ObservationIgnored private let now: () -> ContinuousClock.Instant
  @ObservationIgnored private let chosenDisplay: ScreenSharingChosenDisplay
  private var dismissedDisplaySwitch: ScreenSharingDisplaySwitch?
  @ObservationIgnored private var surface: ScreenSharingSurface?
  @ObservationIgnored private var views: [UUID: (pane: UUID, isOnScreen: Bool)] = [:]
  @ObservationIgnored private var opened: (pane: UUID, at: ContinuousClock.Instant)?
  private var pointer = ScreenSharingPointerInput()
  @ObservationIgnored var videoSize: CGSize?

  public nonisolated static let requestedChroma = ScreenSharingV2Chroma.subsampled

  init(
    connection: ScreenSharingConnection, machineName: String, now: @escaping () -> ContinuousClock.Instant,
    onDisplayChosen: @escaping (String) -> Void
  ) {
    self.connection = connection
    self.machineName = machineName
    self.now = now
    chosenDisplay = ScreenSharingChosenDisplay(connection: connection, save: onDisplayChosen)
    watchSession()
  }

  public static func enableEngineV2(environment: AppEnvironment) {
    ScreenSharingMediaEndpoint.shared.configure { [weak environment] in
      await environment?.screenSharingEndpoint(requestingLocalNetwork: false)
    }
  }

  public var state: ScreenSharingConnectionState { connection.state }

  public var isViewing: Bool { connection.state == .live }

  public var isEnded: Bool { connection.isEnded }

  public var stillConnectingStep: String? {
    guard connection.isTakingLong, case .connecting(let stage) = connection.state else { return nil }

    return stage.step(on: machineName)
  }

  var failure: ScreenSharingPaneFailure? {
    guard case .failed(let reason) = connection.state else { return nil }

    return ScreenSharingPaneFailure(reason: reason, machineName: machineName)
  }

  public var displays: [ServerScreenSharingDisplay] { connection.displays }

  public var unavailableDisplays: [ServerScreenSharingUnavailableDisplay] { connection.unavailableDisplays }

  public var offersAChoiceOfDisplays: Bool { !displays.isEmpty && displays.count + unavailableDisplays.count > 1 }

  public var selectedDisplay: ServerScreenSharingDisplay? { connection.display }

  public var pickedDisplayId: String? {
    guard let pending = connection.displaySwitch, pending.phase == .switching else { return selectedDisplay?.id }

    return pending.displayId
  }

  public var control: ScreenSharingControlSession? { viewed?.control }

  public var diagnostics: ScreenSharingViewerDiagnostics? { viewed?.diagnostics }

  var session: (any ScreenSharingViewingSession)? { connection.session }

  func attachPreview() -> ScreenSharingSurface { connection.attach(.preview) }

  public func openedByUser(pane: UUID) {
    opened = (pane, now())
  }

  public func retry() {
    surface?.retry()
  }

  public func viewHere() {
    surface?.viewHere()
  }

  public func reconnect() {
    connection.restart()
  }

  public func select(displayId id: String) {
    guard id != pickedDisplayId, displays.contains(where: { $0.id == id }) else { return }

    dismissedDisplaySwitch = nil
    connection.switchDisplay(to: id)
    chosenDisplay.choose(id)
  }

  public var displaySwitchFailure: String? {
    guard let result = connection.displaySwitch, result != dismissedDisplaySwitch else { return nil }

    return result.failure
  }

  public func dismissDisplaySwitchFailure() {
    dismissedDisplaySwitch = connection.displaySwitch
  }

  public func toggle(_ modifier: ScreenSharingModifiers) {
    modifiers.formSymmetricDifference(modifier)
  }

  public func type(_ text: String) {
    send(ScreenSharingKeyboard.type(text, modifiers: modifiers))
    modifiers = []
  }

  public func press(_ key: ScreenSharingKey) {
    send(ScreenSharingKeyboard.press(code: key.rawValue, modifiers: modifiers))
    modifiers = []
  }

  public func paste(_ text: String) {
    guard !text.isEmpty else { return }

    send(ScreenSharingKeyboard.type(text, modifiers: []))
  }

  func setOnScreen(_ onScreen: Bool, for view: UUID, showing pane: UUID) {
    views[view] = (pane, onScreen)
    viewsChanged()
  }

  func viewRemoved(_ view: UUID) {
    views[view] = nil
    viewsChanged()
  }

  func pressHardwareKey(_ key: ScreenSharingHardwareKey) -> Bool {
    let asCharacters = session?.keysAreCharacters == true
    guard let events = key.events(asCharacters: asCharacters, onScreen: modifiers) else { return false }
    guard !events.isEmpty else { return true }

    send(events)
    modifiers = []
    return true
  }

  var cursor: ScreenSharingPointer { pointer.position }

  func moveCursor(by delta: CGPoint, in size: CGSize) {
    send(pointer.move(by: delta, in: size))
  }

  func tap(time: TimeInterval) {
    send(pointer.tap(time: time))
  }

  func secondaryClick() {
    send(pointer.secondaryClick())
  }

  func dragBegan() {
    send(pointer.dragBegan())
  }

  func dragEnded() {
    send(pointer.dragEnded())
  }

  func scrollBegan() {
    pointer.scrollBegan()
    session?.scrollGestureBegan()
  }

  func scrolled(dx: Double, dy: Double) {
    send(pointer.scrolled(dx: dx, dy: dy))
  }

  private func send(_ events: [ScreenSharingInputEvent]) {
    guard isViewing, let control else { return }

    control.send(events)
  }

  private func attach() -> ScreenSharingSurface {
    let surface = connection.attach(.phone)
    self.surface = surface
    return surface
  }

  private func viewsChanged() {
    guard !views.isEmpty else { return allViewsClosed() }

    let surface = self.surface ?? attach()
    let onScreen = views.values.contains(where: \.isOnScreen)
    if !onScreen { control?.release() }
    if userJustOpenedAPaneOnScreen() { surface.openedByUser() }
    surface.setOnScreen(onScreen)
  }

  private func userJustOpenedAPaneOnScreen() -> Bool {
    guard let opened else { return false }

    let isFresh = now() - opened.at <= ScreenSharingConnectionDeadlines.pendingOpen
    let isOnScreen = views.values.contains { $0.pane == opened.pane && $0.isOnScreen }
    if isOnScreen || !isFresh { self.opened = nil }
    return isOnScreen && isFresh
  }

  private func allViewsClosed() {
    if keyboardShown { keyboardShown = false }
    control?.release()
    surface?.detach()
    surface = nil
  }

  private func watchSession() {
    let session = withObservationTracking {
      connection.session
    } onChange: { [weak self] in
      Task { @MainActor [weak self] in self?.watchSession() }
    }
    view(session)
  }

  private func view(_ session: (any ScreenSharingViewingSession)?) {
    guard viewed?.session !== session else { return }

    viewed?.session.onCursorChanged = nil
    viewed?.close()
    videoSize = session?.initialDesktopSize.map { CGSize(width: $0.width, height: $0.height) }
    pointer = ScreenSharingPointerInput()
    viewed = session.map { session in
      ScreenSharingViewedSession(session, machineName: machineName) { [weak self] in self?.isViewing == true }
    }
    session?.onCursorChanged = { [weak self] update in
      guard let self, control?.state == .idle else { return }
      pointer.follow(update, videoSize: videoSize)
    }
  }
}
