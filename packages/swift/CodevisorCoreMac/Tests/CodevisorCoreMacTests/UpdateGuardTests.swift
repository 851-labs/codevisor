import CodevisorCore
import Foundation
import Testing

@testable import CodevisorCoreMac

@Suite("UpdateGuard")
struct UpdateGuardTests {
  private struct Folders {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("update-guard-\(UUID().uuidString)")
    var application: URL { root.appendingPathComponent("Codevisor.app") }
    var home: URL { root.appendingPathComponent("update") }
    var record: URL { home.appendingPathComponent("update.json") }

    func updateGuard() -> UpdateGuard {
      UpdateGuard(
        application: application, home: home, databases: [root.appendingPathComponent("data/server.sqlite")])
    }

    func installHelper(_ script: String) throws {
      let helper = application.appendingPathComponent("Contents/Helpers/codevisor-update")
      try FileManager.default.createDirectory(
        at: helper.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data("#!/bin/sh\n\(script)\n".utf8).write(to: helper)
      try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helper.path)
    }

    func writeRecord(build: Int, state: String) throws {
      try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
      try Data(#"{"new_build":\#(build),"state":\#(state)}"#.utf8).write(to: record)
    }

    func remove() { try? FileManager.default.removeItem(at: root) }
  }

  @Test("Only an update that the feed marks is guarded")
  func onlyMarkedUpdates() {
    #expect(UpdateGuard.isRequested(by: ["codevisor:guarded": "true"]))
    #expect(!UpdateGuard.isRequested(by: ["sparkle:version": "3783"]))
    #expect(!UpdateGuard.isRequested(by: ["codevisor:guarded": "false"]))
  }

  @Test("The helper gets a plan with everything it must keep")
  func handsOverThePlan() async throws {
    let folders = Folders()
    defer { folders.remove() }
    try folders.installHelper(#"[ "$1" = prepare ] && cp "$2" "$3""#)

    try await folders.updateGuard().prepare(from: 1, to: 2, process: 42)

    let plan = try #require(
      try JSONSerialization.jsonObject(with: Data(contentsOf: folders.record)) as? [String: Any])
    #expect(plan["old_build"] as? Int == 1)
    #expect(plan["new_build"] as? Int == 2)
    #expect(plan["old_process"] as? Int == 42)
    let place = try #require(plan["place"] as? [String: [String: String]])
    #expect(place["folder"]?["path"] == folders.application.path)
    let databases = try #require(plan["databases"] as? [[String: Any]])
    #expect(databases.map { $0["path"] as? String } == [folders.root.appendingPathComponent("data/server.sqlite").path])
  }

  @Test("The early copy gets the same plan, and leaves the real one alone")
  func asksForAnEarlyCopy() async throws {
    let folders = Folders()
    defer { folders.remove() }
    try folders.installHelper(#"[ "$1" = keep-early ] && [ "$#" = 2 ] && cp "$2" "$(dirname "$2")/given""#)

    try await folders.updateGuard().keepEarly(from: 1, to: 2, process: 42)

    let given = try Data(contentsOf: folders.home.appendingPathComponent("given"))
    let plan = try #require(try JSONSerialization.jsonObject(with: given) as? [String: Any])
    #expect(plan["old_build"] as? Int == 1)
    #expect(plan["state"] as? String == "prepared")
    #expect(!FileManager.default.fileExists(atPath: folders.home.appendingPathComponent("plan.json").path))
  }

  @Test("An app that the person can't replace has no way back", arguments: ["", "Codevisor.app"])
  func knowsWhetherItCanComeBack(closed: String) throws {
    let folders = Folders()
    defer { folders.remove() }
    try folders.installHelper("")
    #expect(folders.updateGuard().canComeBack)
    let folder = folders.application.deletingLastPathComponent().appendingPathComponent(closed).path
    try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: folder)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder) }

    #expect(!folders.updateGuard().canComeBack)
  }

  @Test("The page between the two apps stands where the window was")
  func showsPageBetweenApps() throws {
    let folders = Folders()
    defer { folders.remove() }
    let helper = folders.home.appendingPathComponent("codevisor-update")
    try FileManager.default.createDirectory(at: folders.home, withIntermediateDirectories: true)
    try "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/given\"\n"
      .write(to: helper, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helper.path)
    let frame = CGRect(x: -900, y: 12.5, width: 1280, height: 770)

    let page = try folders.updateGuard().showPage(at: frame, isDark: true, process: 42)
    page.waitUntilExit()

    let given = try String(contentsOf: folders.home.appendingPathComponent("given"), encoding: .utf8)
      .split(separator: "\n").map(String.init)
    #expect(given.first == "page")
    #expect(NSRectFromString(given[1]) == frame)
    #expect(given.suffix(2) == ["42", "dark"])
  }

  @Test("Without a copy of this version the update stops and says why")
  func stopsWithoutACopy() async throws {
    let folders = Folders()
    defer { folders.remove() }
    await #expect(throws: UpdateGuard.Failure.helperMissing) {
      try await folders.updateGuard().prepare(from: 1, to: 2)
    }

    try folders.installHelper("echo 'The disk is full' >&2; exit 1")
    await #expect(throws: UpdateGuard.Failure.refused("The disk is full")) {
      try await folders.updateGuard().prepare(from: 1, to: 2)
    }
  }

  @Test(
    "A build that had to give its place back isn't offered again",
    arguments: [
      (#"{"reopening":{"why":"crashed"}}"#, 2, true),
      (#"{"restored":{"why":"crashed"}}"#, 2, true),
      (#"{"restore_failed":{"why":"crashed"}}"#, 2, true),
      (#"{"restored":{"why":"crashed"}}"#, 3, false),
      (#""healthy""#, 2, false),
      (#"{"not_installed":{"why":"not_replaced"}}"#, 2, false),
    ])
  func rulesOutFailedBuilds(state: String, build: Int, expected: Bool) throws {
    let folders = Folders()
    defer { folders.remove() }
    try folders.writeRecord(build: 2, state: state)
    #expect(folders.updateGuard().rulesOut(build) == expected)
  }

  @Test(
    "The version that came back by itself says so once",
    arguments: [
      (#"{"reopening":{"why":"crashed"}}"#, "crashed"),
      (#"{"restored":{"why":"damaged_data"}}"#, "damaged_data"),
      (#"{"restored":{"why":"asked"}}"#, nil),
      (#""healthy""#, nil),
    ] as [(String, String?)])
  func announcesItsReturn(state: String, expected: String?) throws {
    let folders = Folders()
    defer { folders.remove() }
    let suite = "update-guard-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    try folders.writeRecord(build: 2, state: state)
    #expect(folders.updateGuard().claimReturnNotice(defaults: defaults) == expected)
    #expect(folders.updateGuard().claimReturnNotice(defaults: defaults) == nil)
  }

  @Test("Only a version with the helper says that it opened the data")
  func marksTheDataItOpened() throws {
    let folders = Folders()
    defer { folders.remove() }
    let database = try ClientDatabase(url: folders.root.appendingPathComponent("client.sqlite"))
    try database.migrate()

    try folders.updateGuard().markAsOpened(database, by: "1")
    #expect(try database.metadata(forKey: UpdateGuard.openedByBuildKey) == nil)

    try folders.installHelper("")
    for build in ["2", "3", "3"] {
      try folders.updateGuard().markAsOpened(database, by: build)
      #expect(try database.metadata(forKey: UpdateGuard.openedByBuildKey) == build)
    }
  }

  @Test("Without a record every build is fine")
  func offersEverythingWithoutARecord() {
    #expect(!Folders().updateGuard().rulesOut(2))
  }
}
