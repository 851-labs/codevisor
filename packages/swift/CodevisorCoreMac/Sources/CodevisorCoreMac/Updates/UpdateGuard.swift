import CodevisorClient
import CodevisorCore
import Foundation

public struct UpdateGuard: Sendable {
  public enum Failure: LocalizedError, Equatable {
    case helperMissing
    case refused(String)

    public var errorDescription: String? {
      switch self {
      case .helperMissing:
        "Codevisor could not keep a copy of this version, so it did not update. Download Codevisor again."
      case let .refused(reason):
        "Codevisor could not keep a copy of this version, so it did not update. \(reason)"
      }
    }
  }

  public static let openedByBuildKey = "update_guard.opened_by_build"
  private static let feedElement = "codevisor:guarded"
  private static let serverAgent = "com.851labs.Codevisor.ServerAgent"
  private static let announcedReturnKey = "CodevisorAnnouncedReturnFromBuild"

  private let application: URL
  private let home: URL
  private let databases: [URL]
  private let runner: any CommandRunner

  public init(application: URL, home: URL, databases: [URL], runner: any CommandRunner = ProcessCommandRunner()) {
    self.application = application
    self.home = home
    self.databases = databases
    self.runner = runner
  }

  public static func live() -> UpdateGuard {
    let serverData = CodevisorAppVariant.serverDataDirectoryURL()
    let clientData = CodevisorAppVariant.applicationSupportURL()
    return UpdateGuard(
      application: Bundle.main.bundleURL,
      home: serverData.deletingLastPathComponent().appendingPathComponent("update", isDirectory: true),
      databases: [
        serverData.appendingPathComponent("codevisor-server.sqlite"),
        clientData.appendingPathComponent(ClientDatabase.fileName),
      ]
    )
  }

  public static func isRequested(by feedItem: [AnyHashable: Any]) -> Bool {
    feedItem[feedElement] as? String == "true"
  }

  public var canComeBack: Bool {
    let folder = application.deletingLastPathComponent()
    return [folder, application].allSatisfy { FileManager.default.isWritableFile(atPath: $0.path) }
  }

  public func keepEarly(from oldBuild: Int, to newBuild: Int, process: Int32 = getpid()) async throws {
    let plan = try writePlan("early-plan.json", from: oldBuild, to: newBuild, process: process)
    try await callHelper(["keep-early", plan.path], timeout: .seconds(3600))
  }

  public func prepare(from oldBuild: Int, to newBuild: Int, process: Int32 = getpid()) async throws {
    let plan = try writePlan("plan.json", from: oldBuild, to: newBuild, process: process)
    try await callHelper(["prepare", plan.path, recordURL.path], timeout: .seconds(1800))
  }

  public func showPage(at frame: CGRect, isDark: Bool, process: Int32 = getpid()) throws -> Process {
    let page = Process()
    page.executableURL = home.appendingPathComponent(helper.lastPathComponent)
    page.arguments = ["page", NSStringFromRect(frame), application.path, String(process), isDark ? "dark" : "light"]
    try page.run()
    return page
  }

  private func writePlan(_ name: String, from oldBuild: Int, to newBuild: Int, process: Int32) throws -> URL {
    guard isBundled else { throw Failure.helperMissing }
    let plan = home.appendingPathComponent(name)
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    try JSONEncoder().encode(makePlan(from: oldBuild, to: newBuild, process: process)).write(to: plan, options: .atomic)
    return plan
  }

  private func callHelper(_ arguments: [String], timeout: Duration) async throws {
    let result = try await runner.run(
      executableURL: helper, arguments: arguments, environment: nil, timeout: timeout)
    guard result.exitCode == 0 else {
      throw Failure.refused(result.standardError.trimmingCharacters(in: .whitespacesAndNewlines))
    }
  }

  public func markAsOpened(_ database: ClientDatabase, by build: String) throws {
    guard isBundled, try database.metadata(forKey: Self.openedByBuildKey) != build else { return }
    try database.setMetadata(build, forKey: Self.openedByBuildKey)
  }

  public func rulesOut(_ build: Int) -> Bool {
    guard let record = readRecord(), record.newBuild == build else { return false }
    switch record.state {
    case .cameBack, .restoreFailed: return true
    case .other: return false
    }
  }

  public func claimReturnNotice(defaults: UserDefaults = .standard) -> String? {
    guard let record = readRecord(), case let .cameBack(why) = record.state, why != "asked",
      defaults.integer(forKey: Self.announcedReturnKey) != record.newBuild
    else { return nil }
    defaults.set(record.newBuild, forKey: Self.announcedReturnKey)
    return why
  }

  private func readRecord() -> Record? {
    guard let data = try? Data(contentsOf: recordURL) else { return nil }
    return try? JSONDecoder().decode(Record.self, from: data)
  }

  private var recordURL: URL { home.appendingPathComponent("update.json") }

  private var helper: URL { application.appendingPathComponent("Contents/Helpers/codevisor-update") }

  private var isBundled: Bool { FileManager.default.isExecutableFile(atPath: helper.path) }

  private func makePlan(from oldBuild: Int, to newBuild: Int, process: Int32) -> Plan {
    Plan(
      oldBuild: oldBuild,
      newBuild: newBuild,
      place: .init(folder: .init(path: application.path)),
      staged: "",
      kept: home.appendingPathComponent("old-version").path,
      databases: databases.map(keptDatabase),
      report: home.appendingPathComponent("first-launch.json").path,
      runs: .init(app: .init(agent: Self.serverAgent)),
      oldProcess: process,
      state: "prepared",
      begunMs: 0,
      sinceMs: 0
    )
  }

  private func keptDatabase(_ database: URL) -> Plan.KeptDatabase {
    Plan.KeptDatabase(
      path: database.path,
      copy: home.appendingPathComponent(database.lastPathComponent).path,
      existed: false
    )
  }
}

private struct Plan: Encodable {
  struct Place: Encodable {
    struct Folder: Encodable { let path: String }
    let folder: Folder
  }

  struct Runs: Encodable {
    struct App: Encodable { let agent: String }
    let app: App
  }

  struct KeptDatabase: Encodable {
    let path: String
    let copy: String
    let existed: Bool
  }

  let oldBuild: Int
  let newBuild: Int
  let place: Place
  let staged: String
  let kept: String
  let databases: [KeptDatabase]
  let report: String
  let runs: Runs
  let oldProcess: Int32
  let state: String
  let begunMs: Int
  let sinceMs: Int

  enum CodingKeys: String, CodingKey {
    case place, staged, kept, databases, report, runs, state
    case oldBuild = "old_build"
    case newBuild = "new_build"
    case oldProcess = "old_process"
    case begunMs = "begun_ms"
    case sinceMs = "since_ms"
  }
}

private struct Record: Decodable {
  enum State: Decodable {
    case cameBack(why: String)
    case restoreFailed
    case other

    private enum Name: String, CodingKey {
      case reopening
      case restored
      case restoreFailed = "restore_failed"
    }

    private struct Return: Decodable { let why: String }

    init(from decoder: any Decoder) throws {
      guard let names = try? decoder.container(keyedBy: Name.self), let name = names.allKeys.first else {
        self = .other
        return
      }
      switch name {
      case .reopening, .restored: self = .cameBack(why: try names.decode(Return.self, forKey: name).why)
      case .restoreFailed: self = .restoreFailed
      }
    }
  }

  let newBuild: Int
  let state: State

  enum CodingKeys: String, CodingKey {
    case state
    case newBuild = "new_build"
  }
}
