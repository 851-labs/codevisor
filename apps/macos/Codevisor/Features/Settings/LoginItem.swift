import CodevisorCore
import Observation
import ServiceManagement

@Observable
final class LoginItem {
  private(set) var opensAtLogin = false
  @ObservationIgnored private var isChanging = false

  func refresh() async {
    let status = await Self.status()
    guard !isChanging else { return }

    opensAtLogin = status == .enabled
  }

  func setOpensAtLogin(_ opens: Bool) async {
    isChanging = true
    opensAtLogin = opens
    do {
      try await Self.apply(opens)
    } catch {
      await explain(error)
    }
    isChanging = false
    await refresh()
  }

  private func explain(_ error: any Error) async {
    guard await Self.status() != .requiresApproval else {
      SMAppService.openSystemSettingsLoginItems()
      return
    }

    ErrorReporter.shared.report("Couldn't change Open at login", error: error)
  }

  @concurrent
  private nonisolated static func status() async -> SMAppService.Status {
    SMAppService.mainApp.status
  }

  @concurrent
  private nonisolated static func apply(_ opens: Bool) async throws {
    if opens {
      try SMAppService.mainApp.register()
    } else {
      try await SMAppService.mainApp.unregister()
    }
  }
}
