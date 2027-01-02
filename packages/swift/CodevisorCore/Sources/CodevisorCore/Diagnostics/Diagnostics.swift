import Foundation

public enum DiagnosticIssueName: String, Sendable, CaseIterable {
  case corruptPersistedData = "corrupt_persisted_data"
  case dataDirectoryUnavailable = "data_directory_unavailable"
  case persistenceWriteFailed = "persistence_write_failed"
  case terminalOpenFailed = "terminal_open_failed"
  case appRelaunchFailed = "app_relaunch_failed"
  case updateCameBack = "update_came_back"

  public var component: String {
    switch self {
    case .corruptPersistedData, .dataDirectoryUnavailable, .persistenceWriteFailed:
      "persistence"
    case .terminalOpenFailed:
      "terminal"
    case .appRelaunchFailed, .updateCameBack:
      "updates"
    }
  }
}

@MainActor
public protocol DiagnosticsSink: AnyObject {
  func setEnabled(_ enabled: Bool)
  func setContext(_ context: TelemetryContext)
  func capture(_ error: ReportedError)
  func noteSyncEvent(machineIsLocal: Bool, kind: String)
}

@MainActor
public enum Diagnostics {
  public static var sink: (any DiagnosticsSink)?

  public static func setEnabled(_ enabled: Bool) {
    sink?.setEnabled(enabled)
  }

  public static func setContext(_ context: TelemetryContext) {
    sink?.setContext(context)
  }

  public static func capture(_ error: ReportedError) {
    guard error.shouldReport else { return }
    sink?.capture(error)
  }

  public static func noteSyncEvent(machineIsLocal: Bool, kind: String) {
    sink?.noteSyncEvent(machineIsLocal: machineIsLocal, kind: kind)
  }
}
