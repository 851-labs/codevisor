import Foundation
import Observation

@MainActor
@Observable
public final class FeedModel {
  public nonisolated static let lastSeenKey = "feed.lastSeen"
  static let pageSize = 20
  static let catchUpPages = 10

  public private(set) var threads: [FeedThread] = []
  public private(set) var people: [ServerFeedPerson] = []
  public private(set) var isLoading = false
  public var openThread: FeedThreadTarget?
  private var timeline = FeedTimeline() { didSet { threads = timeline.threads } }
  private var paging = FeedPaging()
  private var servers: Set<String> = []
  @ObservationIgnored private var isActive = false
  @ObservationIgnored private var drafts: [String: FeedDraft] = [:]
  @ObservationIgnored private var mediaMachines: [String: String] = [:]
  @ObservationIgnored private let machines: FeedMachines
  private let reading: FeedReadState

  public init(machines: MachineController, preferences: ClientPreferences) {
    self.machines = FeedMachines(machines: machines)
    reading = FeedReadState(preferences: preferences)
  }

  public func activate() async {
    guard !isActive else { return }

    isActive = true
    isLoading = true
    defer { isLoading = false }
    await onEachMachine(machines.ready) { await $0.refresh(from: $1) }
  }

  public func refresh() async {
    await onEachMachine(machines.ready) { await $0.refresh(from: $1) }
  }

  func machineConnected(_ machineId: String) async {
    guard isActive else { return }

    await refresh(from: machineId)
  }

  func receive(_ change: ServerFeedChange, from machineId: String) async {
    guard isActive else { return }

    timeline.apply(change, from: machineId)
    guard case let .post(post) = change, timeline.posts[post.rootId] == nil else { return }

    await loadThread(of: post.id, from: machineId)
  }

  public func listedThreads(asOf time: String? = nil) -> [FeedThread] {
    placedThreads(asOf: time).map(\.thread)
  }

  public func lastNewThread(asOf time: String? = nil) -> FeedThread.ID? {
    guard let newSince = reading.newSince else { return nil }

    let placed = placedThreads(asOf: time)
    let isNew = { (place: PlacedThread) in (place.shown.newsAt ?? "") > newSince }
    guard let last = placed.last(where: isNew), last.thread.id != placed.last?.thread.id else { return nil }

    return last.thread.id
  }

  private typealias PlacedThread = (thread: FeedThread, shown: FeedThread)

  private func placedThreads(asOf time: String?) -> [PlacedThread] {
    let oldest = paging.oldestComplete(on: machines.ready) ?? ""
    let placed = threads.compactMap { thread -> PlacedThread? in
      guard thread.bumpedAt >= oldest else { return nil }
      guard let time else { return (thread, thread) }

      return thread.asOf(time).map { (thread, $0) }
    }
    return placed.sorted { ($0.shown.bumpedAt, $0.thread.id) > ($1.shown.bumpedAt, $1.thread.id) }
  }

  public func waitingThreads(since time: String?) -> Int {
    guard let time else { return 0 }

    return listedThreads().count { $0.bumpedAt > time }
  }

  public func thread(_ rootId: String) -> FeedThread? {
    threads.first { $0.id == rootId }
  }

  public var newestPostAt: String? { timeline.posts.values.map(\.createdAt).max() }

  public var hasMore: Bool { !paging.next(on: machines.ready).isEmpty }

  public func loadMore() async {
    let next = paging.next(on: machines.ready)
    await onEachMachine(Array(next.keys)) { await $0.loadPage(before: next[$1], from: $1) }
  }

  public func reloadThread(_ rootId: String) async {
    guard let machineId = machine(holding: rootId) else { return }

    await loadThread(of: rootId, from: machineId)
  }

  public func loadPeople() async {
    var found: [ServerFeedPerson] = []
    for machineId in feedServers {
      let known = (try? await machines.client(for: machineId).feedPeople()) ?? []
      found += known.filter { person in !person.isUser && !found.contains { $0.isSamePerson(as: person) } }
    }
    people = found
  }

  public var unreadCount: Int { threads.count(where: reading.isUnread) }

  public func markSeen(whileReading: Bool) {
    reading.see(threads, whileReading: whileReading)
  }

  public func markSeen(_ thread: FeedThread) {
    reading.see(thread)
  }

  public func leave() {
    reading.leave()
  }

  public func draft(replyingTo post: ServerFeedPost? = nil) -> FeedDraft {
    let key = post?.rootId ?? ""
    let draft = drafts[key] ?? FeedDraft(feed: self)
    draft.replyTo = post
    drafts[key] = draft
    return draft
  }

  public func setLiked(_ liked: Bool, _ post: ServerFeedPost) async {
    guard let machineId = machine(holding: post.id) else { return reportOffline("Couldn't Update Like") }

    noteLike(liked, of: post)
    do {
      _ = try await machines.client(for: machineId).setFeedPostLiked(id: post.id, liked)
    } catch {
      noteLike(!liked, of: post)
      ErrorReporter.shared.report("Couldn't Update Like", error: error)
    }
  }

  public func delete(_ post: ServerFeedPost) async {
    guard let machineId = machine(holding: post.id) else { return reportOffline("Couldn't Delete Post") }

    do {
      try await machines.client(for: machineId).deleteFeedPost(id: post.id)
      timeline.apply(.deleted(postId: post.id), from: machineId)
    } catch {
      ErrorReporter.shared.report("Couldn't Delete Post", error: error)
    }
  }

  func publish(_ request: ServerCreateFeedPostRequest, on machineId: String) async throws -> ServerFeedPost {
    let created = try await client(for: machineId).createFeedPost(request)
    timeline.add(created.post, from: machineId)
    return created.post
  }

  func client(for machineId: String) -> any CodevisorServerClienting {
    machines.client(for: machineId)
  }

  func uploadLimitBytes(on machineId: String) -> Int {
    machines.uploadLimitBytes(on: machineId)
  }

  func postingMachine(replyingTo post: ServerFeedPost?) -> String? {
    guard let post else { return feedServers.first }

    let authors = machines.machineId(forKey: post.author.machineId ?? post.machineId)
    return machine(holding: post.id, preferring: authors)
  }

  public func machineId(of person: ServerFeedPerson) -> String? {
    machines.machineId(forKey: person.machineId)
  }

  public func mediaMachine(for fileId: String, in post: ServerFeedPost) -> String? {
    if let known = mediaMachines[fileId] { return known }

    let origin = machines.machineId(forKey: post.machineId)
    return feedServers.first { $0 == origin } ?? feedServers.first
  }

  public func readMedia(
    _ fileId: String, using read: (any CodevisorServerClienting) async throws -> Data
  ) async throws -> Data {
    var failures: [any Error] = []
    for machineId in mediaCandidates(for: fileId) {
      do {
        let data = try await read(machines.client(for: machineId))
        mediaMachines[fileId] = machineId
        return data
      } catch {
        failures.append(error)
      }
    }
    throw FeedMediaMissing(after: failures) ?? failures.last ?? CodevisorServerClientError.invalidResponse
  }

  private func mediaCandidates(for fileId: String) -> [String] {
    guard let known = mediaMachines[fileId] else { return feedServers }

    return [known] + feedServers.filter { $0 != known }
  }

  private var feedServers: [String] { machines.ready.filter(servers.contains) }

  private func machine(holding postId: String, preferring preferred: String? = nil) -> String? {
    let holders = timeline.machines(holding: postId)
    let candidates = feedServers.filter(holders.contains)
    if let preferred, candidates.contains(preferred) { return preferred }
    return candidates.first
  }

  private func noteLike(_ liked: Bool, of post: ServerFeedPost) {
    let like = ServerFeedLike(postId: post.id, by: .user, liked: liked, at: FeedClock.now())
    timeline.apply(.like(like), from: "")
  }

  private func reportOffline(_ title: String) {
    ErrorReporter.shared.report(title, message: "None of the machines that have this post are connected.")
  }

  private func refresh(from machineId: String) async {
    guard let deepest = paging[machineId] else { return await loadUnseen(from: machineId) }

    let known = timeline.postIds(heldBy: machineId)
    let newestKnown = threads.filter { known.contains($0.id) }.map(\.bumpedAt).max() ?? ""
    var before: String?
    for _ in 0..<Self.catchUpPages {
      guard await loadPage(before: before, from: machineId),
        case let .more(next) = paging[machineId]
      else { return }

      if next <= newestKnown {
        paging[machineId] = deepest
        return
      }
      before = next
    }
  }

  private func loadUnseen(from machineId: String) async {
    let lastSeen = reading.lastSeen
    var before: String?
    for _ in 0..<Self.catchUpPages {
      guard await loadPage(before: before, from: machineId), !lastSeen.isEmpty,
        case let .more(next) = paging[machineId], next > lastSeen
      else { return }

      before = next
    }
  }

  @discardableResult
  private func loadPage(before: String?, from machineId: String) async -> Bool {
    let known = timeline.postIds(heldBy: machineId)
    guard
      let page = try? await machines.client(for: machineId)
        .feed(before: before, limit: Self.pageSize)
    else { return false }

    servers.insert(machineId)
    let listed = Set(page.threads.flatMap(\.posts).map(\.id))
    let covered = threads.filter { thread in
      thread.bumpedAt < (before ?? "~") && thread.bumpedAt >= (page.next ?? "")
    }
    let missing = Set(covered.flatMap(\.posts).map(\.id)).intersection(known).subtracting(listed)

    var updated = timeline
    updated.forget(missing, heldBy: machineId)
    for post in page.threads.flatMap(\.posts) { updated.add(post, from: machineId) }
    timeline = updated
    paging[machineId] = page.next.map { .more(before: $0) } ?? .end
    return true
  }

  private func loadThread(of postId: String, from machineId: String) async {
    guard let thread = try? await machines.client(for: machineId).feedThread(postId: postId) else { return }

    var updated = timeline
    for post in thread.posts { updated.add(post, from: machineId) }
    timeline = updated
  }

  private func onEachMachine(
    _ machineIds: [String], _ work: @escaping @MainActor @Sendable (FeedModel, String) async -> Void
  ) async {
    await withTaskGroup(of: Void.self) { group in
      for machineId in machineIds {
        group.addTask { await work(self, machineId) }
      }
    }
  }
}
