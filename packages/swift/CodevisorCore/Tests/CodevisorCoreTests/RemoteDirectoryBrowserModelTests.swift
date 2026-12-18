import Foundation
import Testing
import CodevisorTestSupport

@testable import CodevisorCore

private final class FakeRemoteFs: @unchecked Sendable {
  private let lock = NSLock()
  private var listings: [String: ServerFsListing]
  private var hiddenListings: [String: ServerFsListing]
  private var failures: [String: CodevisorServerClientError]
  private var _fetchedPaths: [String] = []

  init(
    listings: [String: ServerFsListing],
    hiddenListings: [String: ServerFsListing] = [:],
    failures: [String: CodevisorServerClientError] = [:]
  ) {
    self.listings = listings
    self.hiddenListings = hiddenListings
    self.failures = failures
  }

  var fetchedPaths: [String] {
    lock.withLock { _fetchedPaths }
  }

  func setListing(_ listing: ServerFsListing) {
    lock.withLock { listings[listing.path] = listing }
  }

  func lister() -> RemoteDirectoryBrowserModel.Lister {
    { [self] path, showHidden in
      lock.withLock { _fetchedPaths.append(path) }
      if let failure = lock.withLock({ failures[path] }) {
        throw failure
      }
      let listing = lock.withLock {
        showHidden ? (hiddenListings[path] ?? listings[path]) : listings[path]
      }
      guard let listing else {
        throw CodevisorServerClientError.httpStatus(
          404, #"{"error":"No such directory: \#(path)","code":"not_found"}"#
        )
      }
      return listing
    }
  }
}

private final class FakeRemoteDirectoryCreator: @unchecked Sendable {
  private let lock = NSLock()
  private var _createdPaths: [String] = []
  private let failure: CodevisorServerClientError?

  init(failure: CodevisorServerClientError? = nil) {
    self.failure = failure
  }

  var createdPaths: [String] {
    lock.withLock { _createdPaths }
  }

  func creator() -> RemoteDirectoryCreationModel.Creator {
    { [self] path in
      lock.withLock { _createdPaths.append(path) }
      if let failure { throw failure }
      return path
    }
  }
}

private func listing(_ path: String, children: [String], gitRepos: Set<String> = []) -> ServerFsListing {
  ServerFsListing(
    path: path,
    parent: path == "/" ? nil : (path as NSString).deletingLastPathComponent,
    entries: children.map { name in
      ServerFsEntry(
        name: name,
        path: path == "/" ? "/\(name)" : "\(path)/\(name)",
        isGitRepo: gitRepos.contains(name)
      )
    }
  )
}

@MainActor
@Suite("RemoteDirectoryBrowserModel")
struct RemoteDirectoryBrowserModelTests {
  @Test("An older Go to Folder success or failure cannot replace newer navigation", arguments: [false, true])
  func overlappingGoTo(fails: Bool) async {
    let entered = TestSignal()
    let release = TestSignal()
    let model = RemoteDirectoryBrowserModel(machineName: "Remote") { path, _ in
      if path == "/older" {
        entered.signal()
        await release.wait()
        if fails { throw URLError(.cannotFindHost) }
      }
      return listing(path, children: [])
    }
    let old = Task { await model.goToPath("/older") }
    await entered.wait()
    #expect(await model.goToPath("/newer"))
    release.signal()
    #expect(await old.value == false)
    #expect(model.chosenPath == "/newer")
    #expect(model.goToError == nil)
  }

  @Test("A listing invalidated by folder creation cannot repopulate the cache late")
  func invalidationDuringFetch() async {
    let reads = TestSignal()
    let release = TestSignal()
    let model = RemoteDirectoryBrowserModel(machineName: "Remote") { path, _ in
      if path == "/home" {
        reads.signal()
        if reads.value == 1 { await release.wait(); return listing(path, children: []) }
        return listing(path, children: ["new"])
      }
      return listing(path, children: [])
    }
    let old = Task { await model.open("/home") }
    await reads.wait()
    await model.revealCreatedFolder("/home/new", parentPath: "/home")
    release.signal()
    await old.value
    await model.open("/home")
    #expect(model.columns[0].listing?.entries.map(\.name) == ["new"])
  }
  private func makeFs() -> FakeRemoteFs {
    FakeRemoteFs(
      listings: [
        "/": listing("/", children: ["home"]),
        "/home": listing("/home", children: ["user"]),
        "/home/user": listing("/home/user", children: ["docs", "src"]),
        "/home/user/src": listing("/home/user/src", children: ["alpha", "beta"], gitRepos: ["alpha"]),
        "/home/user/src/alpha": listing("/home/user/src/alpha", children: []),
        "/home/user/src/beta": listing("/home/user/src/beta", children: []),
        "/home/user/docs": listing("/home/user/docs", children: []),
      ]
    )
  }

  private func makeModel(_ fs: FakeRemoteFs) -> RemoteDirectoryBrowserModel {
    RemoteDirectoryBrowserModel(machineName: "devbox", list: fs.lister())
  }

  @Test("Opening a folder shows it as the single column")
  func initialLoad() async {
    let model = makeModel(makeFs())
    await model.open("/home/user")
    #expect(model.columns.count == 1)
    #expect(model.columns[0].listing?.path == "/home/user")
    #expect(model.chosenPath == "/home/user")
    #expect(model.canGoUp)
  }

  @Test("Selecting an entry appends a child column and chosenPath follows the selection")
  func selectAppendsChild() async {
    let model = makeModel(makeFs())
    await model.open("/home/user")
    await model.select("/home/user/src", inColumn: "/home/user")
    #expect(model.columns.map(\.path) == ["/home/user", "/home/user/src"])
    #expect(model.columns[0].selectedEntryPath == "/home/user/src")
    #expect(model.columns[1].listing?.entries.map(\.name) == ["alpha", "beta"])
    #expect(model.chosenPath == "/home/user/src")
  }

  @Test("Re-selecting in an earlier column truncates deeper columns")
  func reselectTruncates() async {
    let model = makeModel(makeFs())
    await model.open("/home/user")
    await model.select("/home/user/src", inColumn: "/home/user")
    await model.select("/home/user/src/alpha", inColumn: "/home/user/src")
    #expect(model.columns.count == 3)
    await model.select("/home/user/docs", inColumn: "/home/user")
    #expect(model.columns.map(\.path) == ["/home/user", "/home/user/docs"])
    #expect(model.chosenPath == "/home/user/docs")
  }

  @Test("Re-clicking the current selection is a no-op")
  func reselectSameEntryIsNoOp() async {
    let fs = makeFs()
    let model = makeModel(fs)
    await model.open("/home/user")
    await model.select("/home/user/src", inColumn: "/home/user")
    await model.select("/home/user/src/alpha", inColumn: "/home/user/src")
    let fetchCount = fs.fetchedPaths.count
    await model.select("/home/user/src", inColumn: "/home/user")
    #expect(fs.fetchedPaths.count == fetchCount)
    #expect(model.columns.count == 3)
    #expect(model.chosenPath == "/home/user/src/alpha")
  }

  @Test("Selecting a folder that fails to list keeps the error inside its column")
  func selectFailureShowsColumnError() async {
    let fs = FakeRemoteFs(
      listings: ["/home/user": listing("/home/user", children: ["locked"])],
      failures: [
        "/home/user/locked": .httpStatus(
          403, #"{"error":"Permission denied","code":"permission_denied"}"#
        )
      ]
    )
    let model = makeModel(fs)
    await model.open("/home/user")
    await model.select("/home/user/locked", inColumn: "/home/user")
    #expect(model.columns.count == 2)
    #expect(model.columns[1].errorMessage?.contains("isn't allowed to read") == true)
    #expect(model.chosenPath == "/home/user/locked")
  }

  @Test("prependParent adds the parent as the leftmost column with the old root selected")
  func prependParent() async {
    let model = makeModel(makeFs())
    await model.open("/home/user")
    await model.prependParent()
    #expect(model.columns.map(\.path) == ["/home", "/home/user"])
    #expect(model.columns[0].selectedEntryPath == "/home/user")
    #expect(model.chosenPath == "/home/user")
  }

  @Test("prependParent at the filesystem root is a no-op")
  func prependParentAtRoot() async {
    let model = makeModel(makeFs())
    await model.open("/home/user")
    await model.open("/")
    #expect(!model.canGoUp)
    await model.prependParent()
    #expect(model.columns.map(\.path) == ["/"])
  }

  @Test("goToPath jumps on success and resets the column stack")
  func goToPathSuccess() async {
    let model = makeModel(makeFs())
    await model.open("/home/user")
    await model.select("/home/user/src", inColumn: "/home/user")
    let moved = await model.goToPath("  /home/user/docs  ")
    #expect(moved)
    #expect(model.columns.map(\.path) == ["/home/user/docs"])
    #expect(model.goToError == nil)
  }

  @Test("goToPath failure keeps the current columns and reports guidance")
  func goToPathFailure() async {
    let model = makeModel(makeFs())
    await model.open("/home/user")
    let moved = await model.goToPath("/home/user/missing")
    #expect(!moved)
    #expect(model.columns.map(\.path) == ["/home/user"])
    #expect(model.goToError?.contains("doesn't exist on devbox") == true)
  }

  @Test("goToPath rejects empty input with path guidance")
  func goToPathEmpty() async {
    let model = makeModel(makeFs())
    await model.open("/home/user")
    let moved = await model.goToPath("   ")
    #expect(!moved)
    #expect(model.goToError?.contains("absolute path") == true)
  }

  @Test("Revisiting a directory hits the cache instead of refetching")
  func cacheAvoidsRefetch() async {
    let fs = makeFs()
    let model = makeModel(fs)
    await model.open("/home/user")
    await model.select("/home/user/src", inColumn: "/home/user")
    await model.select("/home/user/docs", inColumn: "/home/user")
    let fetchCount = fs.fetchedPaths.count
    await model.select("/home/user/src", inColumn: "/home/user")
    #expect(fs.fetchedPaths.count == fetchCount)
    #expect(model.columns[1].listing?.path == "/home/user/src")
  }

  @Test("Toggling hidden folders reloads every column and keeps surviving selections")
  func showHiddenReloads() async {
    let fs = FakeRemoteFs(
      listings: [
        "/home/user": listing("/home/user", children: ["docs", "src"]),
        "/home/user/src": listing("/home/user/src", children: ["alpha"]),
      ],
      hiddenListings: [
        "/home/user": listing("/home/user", children: [".config", "docs", "src"]),
        "/home/user/src": listing("/home/user/src", children: [".git", "alpha"]),
      ]
    )
    let model = makeModel(fs)
    await model.open("/home/user")
    await model.select("/home/user/src", inColumn: "/home/user")
    await model.setShowHidden(true)
    #expect(model.showHidden)
    #expect(model.columns.map(\.path) == ["/home/user", "/home/user/src"])
    #expect(model.columns[0].listing?.entries.map(\.name) == [".config", "docs", "src"])
    #expect(model.columns[0].selectedEntryPath == "/home/user/src")
    #expect(model.columns[1].listing?.entries.map(\.name) == [".git", "alpha"])
    #expect(model.chosenPath == "/home/user/src")
  }

  @Test("Toggling hidden truncates below a selection that disappeared")
  func showHiddenTruncatesDeadSelection() async {
    let fs = FakeRemoteFs(
      listings: [
        "/home/user": listing("/home/user", children: ["src"]),
        "/home/user/.work": listing("/home/user/.work", children: []),
      ],
      hiddenListings: [
        "/home/user": listing("/home/user", children: [".work", "src"])
      ]
    )
    let model = makeModel(fs)
    await model.open("/home/user")
    await model.setShowHidden(true)
    await model.select("/home/user/.work", inColumn: "/home/user")
    #expect(model.columns.count == 2)
    await model.setShowHidden(false)
    #expect(model.columns.map(\.path) == ["/home/user"])
    #expect(model.columns[0].selectedEntryPath == nil)
    #expect(model.chosenPath == "/home/user")
  }

  @Test("open failure renders guidance inside the column")
  func openFailure() async {
    let fs = FakeRemoteFs(
      listings: ["/home/user": listing("/home/user", children: [])]
    )
    let model = makeModel(fs)
    await model.open("/home/user")
    await model.open("/vanished")
    #expect(model.columns.count == 1)
    #expect(model.columns[0].errorMessage?.contains("doesn't exist on devbox") == true)
    #expect(model.chosenPath == nil)
  }

  @Test("Classified errors map to actionable guidance")
  func guidanceMessages() {
    typealias Model = RemoteDirectoryBrowserModel
    #expect(
      Model.guidance(code: "not_found", fallback: "x", machineName: "devbox")
        .contains("doesn't exist on devbox"))
    #expect(
      Model.guidance(code: "permission_denied", fallback: "x", machineName: "devbox")
        .contains("isn't allowed to read"))
    #expect(
      Model.guidance(code: "not_a_directory", fallback: "x", machineName: "devbox")
        == "That path is a file, not a folder.")
    #expect(
      Model.guidance(code: "invalid_path", fallback: "x", machineName: "devbox")
        .contains("absolute path"))
    #expect(
      Model.guidance(code: nil, fallback: "server said no", machineName: "devbox")
        == "server said no")
  }

  @Test("Revealing a created folder preserves its ancestor columns and refreshes its parent")
  func revealCreatedFolderInvalidatesParent() async {
    let fs = makeFs()
    let model = makeModel(fs)
    await model.open("/")
    await model.select("/home", inColumn: "/")
    await model.select("/home/user", inColumn: "/home")
    fs.setListing(listing("/home/user", children: ["docs", "fresh", "src"]))
    fs.setListing(listing("/home/user/fresh", children: []))

    await model.revealCreatedFolder("/home/user/fresh", parentPath: "/home/user")
    #expect(model.columns.map(\.path) == ["/", "/home", "/home/user", "/home/user/fresh"])
    #expect(model.columns[2].selectedEntryPath == "/home/user/fresh")
    #expect(model.columns[2].listing?.entries.map(\.name).contains("fresh") == true)
    #expect(model.chosenPath == "/home/user/fresh")
    #expect(fs.fetchedPaths.filter { $0 == "/home/user" }.count == 2)
  }
}

@MainActor
@Suite("RemoteDirectoryCreationModel")
struct RemoteDirectoryCreationModelTests {
  @Test func createsOneChildOnWindowsIncludingAtDriveRoot() async {
    let fake = FakeRemoteDirectoryCreator()
    let model = RemoteDirectoryCreationModel(machineName: "Windows", create: fake.creator())
    let root = "D:\\"
    let folder = await model.createFolder(named: "My project", in: root)

    #expect(folder == #"D:\My project"#)
    #expect(ServerFilePath.parent(of: folder ?? "") == root)
    #expect(await model.createFolder(named: #"..\secret"#, in: root) == nil)
    #expect(await model.createFolder(named: "file:stream", in: root) == nil)
    #expect(fake.createdPaths == [#"D:\My project"#])
  }

  @Test("Trims a valid name and creates exactly one child folder")
  func createsChildFolder() async {
    let fake = FakeRemoteDirectoryCreator()
    let model = RemoteDirectoryCreationModel(machineName: "devbox", create: fake.creator())

    let path = await model.createFolder(named: "  fresh  ", in: "/home/user")

    #expect(path == "/home/user/fresh")
    #expect(fake.createdPaths == ["/home/user/fresh"])
    #expect(model.errorMessage == nil)
    #expect(!model.isCreating)
  }

  @Test("Rejects empty, path-like, dot, and duplicate names before calling the server")
  func rejectsInvalidNames() async {
    let fake = FakeRemoteDirectoryCreator()
    let model = RemoteDirectoryCreationModel(machineName: "devbox", create: fake.creator())

    #expect(await model.createFolder(named: "   ", in: "/home/user") == nil)
    #expect(await model.createFolder(named: "nested/folder", in: "/home/user") == nil)
    #expect(await model.createFolder(named: "..", in: "/home/user") == nil)
    #expect(
      await model.createFolder(
        named: "docs",
        in: "/home/user",
        existingNames: ["docs"]
      ) == nil)
    #expect(fake.createdPaths.isEmpty)
    #expect(model.errorMessage?.contains("already exists") == true)
  }

  @Test("Maps classified server failures to actionable creation guidance")
  func mapsCreationFailure() async {
    let failure = CodevisorServerClientError.httpStatus(
      403,
      #"{"error":"Permission denied","code":"permission_denied"}"#
    )
    let fake = FakeRemoteDirectoryCreator(failure: failure)
    let model = RemoteDirectoryCreationModel(machineName: "devbox", create: fake.creator())

    #expect(await model.createFolder(named: "fresh", in: "/locked") == nil)
    #expect(model.errorMessage?.contains("isn't allowed to create") == true)
    #expect(fake.createdPaths == ["/locked/fresh"])
    #expect(!model.isCreating)
  }
}
