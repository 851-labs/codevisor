import Observation
import ScreenSharingConnection

@MainActor
final class ScreenSharingChosenDisplay {
  private let connection: ScreenSharingConnection
  private let save: (String) -> Void
  private var chosen: String?
  private var switchBeforeThePick: ScreenSharingDisplaySwitch?

  init(connection: ScreenSharingConnection, save: @escaping (String) -> Void) {
    self.connection = connection
    self.save = save
    watch()
  }

  func choose(_ displayId: String) {
    chosen = displayId
    switchBeforeThePick = connection.displaySwitch
    settle()
  }

  private func watch() {
    withObservationTracking {
      _ = (connection.state, connection.display, connection.displaySwitch)
    } onChange: { [weak self] in
      Task { @MainActor [weak self] in self?.watch() }
    }
    settle()
  }

  private func settle() {
    guard let chosen else { return }

    if isRefused(chosen) {
      self.chosen = nil
    } else if isShown(chosen) {
      self.chosen = nil
      save(chosen)
    }
  }

  private func isRefused(_ displayId: String) -> Bool {
    guard let result = connection.displaySwitch, result != switchBeforeThePick else { return false }

    return result.displayId == displayId && result.failure != nil
  }

  private func isShown(_ displayId: String) -> Bool {
    connection.state == .live && connection.display?.id == displayId && connection.displaySwitch?.phase != .switching
  }
}
