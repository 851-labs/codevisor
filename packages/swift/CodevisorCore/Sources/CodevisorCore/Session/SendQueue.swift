import ACPKit
import Foundation
import Observation

@MainActor
@Observable
final class SendQueue {
  enum Readiness: Equatable {
    case ready
    case waiting
    case startingMachine
    case failed(String)
  }

  enum Preparation {
    case ready(SessionModel)
    case failed(String)
    case withdrawn
  }

  enum Route: Equatable {
    case bot(afterSequence: Int?)
    case agent(ServerPromptDelivery, landsInQueue: Bool)

    var landsInPromptQueue: Bool {
      guard case let .agent(_, landsInQueue) = self else { return false }
      return landsInQueue
    }
  }

  struct Unsent: Equatable {
    let message: UserMessage
    let route: Route
    let delivery: TranscriptDelivery?
  }

  static let progressDelay: Duration = .seconds(1)

  private enum Stage: Equatable {
    case preparing
    case handedOff
    case failed(String)
  }

  private enum UploadOutcome {
    case uploaded([Attachment])
    case withdrawn
    case failed(String)
  }

  private struct Entry {
    let message: UserMessage
    let attachmentIDs: [UUID]
    let route: Route
    let queuedAt = Date()
    var attemptStartedAt = Date()
    var stage = Stage.preparing
    var showsProgress = false
    var attempt = 0

    var delivery: TranscriptDelivery? {
      if case let .failed(reason) = stage { return .failed(reason: reason) }
      return showsProgress ? .sending : nil
    }
  }

  private var entries: [Entry] = [] { didSet { onChange() } }
  @ObservationIgnored private var worker: Task<Void, Never>?
  @ObservationIgnored private let attachments: ComposerAttachments
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let readiness: @MainActor () -> Readiness
  @ObservationIgnored private let connect: @MainActor (UserMessage) async -> Preparation
  @ObservationIgnored private let deliver: @MainActor (UserMessage, Route, SessionModel) async -> Void
  @ObservationIgnored private let onUploaded: (_ uploaded: Attachment, _ sentFileID: String) -> Void
  @ObservationIgnored private let onChange: () -> Void

  init(
    attachments: ComposerAttachments,
    clock: any Clock<Duration> = ContinuousClock(),
    readiness: @escaping @MainActor () -> Readiness,
    connect: @escaping @MainActor (UserMessage) async -> Preparation,
    deliver: @escaping @MainActor (UserMessage, Route, SessionModel) async -> Void,
    onUploaded: @escaping (_ uploaded: Attachment, _ sentFileID: String) -> Void,
    onChange: @escaping () -> Void
  ) {
    self.attachments = attachments
    self.clock = clock
    self.readiness = readiness
    self.connect = connect
    self.deliver = deliver
    self.onUploaded = onUploaded
    self.onChange = onChange
  }

  func enqueue(_ message: UserMessage, attachmentIDs: [UUID], route: Route) {
    entries.append(Entry(message: message, attachmentIDs: attachmentIDs, route: route))
    giveUp(on: message.id, attempt: 0)
    startWorker()
  }

  func holdsFailure(_ id: UUID) -> Bool {
    guard let index = index(of: id), case .failed = entries[index].stage else { return false }
    return true
  }

  func route(of id: UUID) -> Route? {
    index(of: id).map { entries[$0].route }
  }

  func attemptStartedAt(of id: UUID) -> Date? {
    index(of: id).map { entries[$0].attemptStartedAt }
  }

  func retry(_ id: UUID) {
    guard holdsFailure(id), let index = index(of: id) else { return }

    for attachmentID in entries[index].attachmentIDs { attachments.retryAttachment(id: attachmentID) }
    entries[index].stage = .preparing
    entries[index].showsProgress = false
    entries[index].attempt += 1
    entries[index].attemptStartedAt = Date()
    giveUp(on: id, attempt: entries[index].attempt)
    startWorker()
  }

  func retryFailures() {
    for entry in entries where entry.stage != .preparing && entry.stage != .handedOff {
      retry(entry.message.id)
    }
  }

  func delete(_ id: UUID) {
    guard holdsFailure(id), let index = index(of: id) else { return }

    let entry = entries.remove(at: index)
    attachments.releaseSent(entry.attachmentIDs)
  }

  func withdrawPreparing() -> [UserMessage] {
    let preparing = entries.filter { $0.stage == .preparing }
    entries.removeAll { $0.stage == .preparing }
    attachments.returnToDraft(preparing.flatMap(\.attachmentIDs))
    return preparing.map(\.message)
  }

  var unsent: [Unsent] {
    entries.map { Unsent(message: $0.message, route: $0.route, delivery: $0.delivery) }
  }

  var unsentBotMessages: [UnsentBotMessage] {
    entries.compactMap { entry in
      guard case let .bot(afterSequence) = entry.route else { return nil }
      return UnsentBotMessage(
        message: TranscriptBotMessage(
          id: entry.message.id.uuidString.lowercased(), sender: .user, text: entry.message.text,
          attachments: entry.message.attachments, delivery: entry.delivery, localSentAt: entry.queuedAt),
        afterSequence: afterSequence)
    }
  }

  private func startWorker() {
    guard worker == nil else { return }

    worker = Task { [weak self] in
      await self?.drain()
      self?.worker = nil
    }
  }

  private func drain() async {
    while let message = entries.first(where: { $0.stage == .preparing })?.message {
      await send(message)
    }
  }

  private func send(_ message: UserMessage) async {
    if let failure = await readinessFailure() { return failPreparing(failure) }
    guard isPreparing(message.id) else { return }

    switch await connect(message) {
    case let .ready(model): await send(message.id, through: model)
    case let .failed(reason): failPreparing(reason)
    case .withdrawn: withdraw(message.id)
    }
  }

  private func giveUp(on id: UUID, attempt: Int) {
    Task { [weak self, clock] in
      guard (try? await clock.sleep(for: UnreachableSend.limit)) != nil else { return }
      guard let self, self.isPreparing(id), let index = self.index(of: id), self.entries[index].attempt == attempt
      else { return }
      switch self.readiness() {
      case .waiting: self.fail(id, UnreachableSend.reason)
      case .startingMachine: await self.giveUpAfterMachineStarts(on: id, attempt: attempt)
      case .ready, .failed: return
      }
    }
  }

  private func giveUpAfterMachineStarts(on id: UUID, attempt: Int) async {
    _ = await ObservedState.first { readiness() == .startingMachine ? nil : true }
    giveUp(on: id, attempt: attempt)
  }

  private func isPreparing(_ id: UUID) -> Bool {
    index(of: id).map { entries[$0].stage == .preparing } ?? false
  }

  private func readinessFailure() async -> String? {
    let outcome = await ObservedState.first { Self.settled(readiness()) }
    guard case let .failed(reason)? = outcome else { return nil }
    return reason
  }

  private func send(_ id: UUID, through model: SessionModel) async {
    let progress = showProgress(for: id, after: Self.progressDelay)
    defer { progress.cancel() }
    switch await ObservedState.first({ uploadOutcome(for: id) }) {
    case let .uploaded(uploaded)?: handOff(id, attachments: uploaded, to: model)
    case let .failed(reason)?: fail(id, reason)
    case .withdrawn?, nil: return
    }
  }

  private func handOff(_ id: UUID, attachments uploaded: [Attachment], to model: SessionModel) {
    guard let index = index(of: id) else { return }

    let entry = entries[index]
    zip(entry.message.attachments, uploaded).forEach { onUploaded($1, $0.fileId) }
    entries[index].stage = .handedOff
    let message = UserMessage(id: id, text: entry.message.text, attachments: uploaded)
    Task { [weak self, deliver] in
      await deliver(message, entry.route, model)
      self?.finish(id)
    }
  }

  private func finish(_ id: UUID) {
    guard let index = index(of: id) else { return }

    let entry = entries.remove(at: index)
    attachments.releaseSent(entry.attachmentIDs)
  }

  private func withdraw(_ id: UUID) {
    guard let index = index(of: id) else { return }

    let entry = entries.remove(at: index)
    attachments.returnToDraft(entry.attachmentIDs)
  }

  private func fail(_ id: UUID, _ reason: String) {
    guard let index = index(of: id) else { return }
    entries[index].stage = .failed(reason)
  }

  private func failPreparing(_ reason: String) {
    for index in entries.indices where entries[index].stage == .preparing {
      entries[index].stage = .failed(reason)
    }
  }

  private func showProgress(for id: UUID, after delay: Duration) -> Task<Void, Never> {
    Task { [weak self, clock] in
      guard (try? await clock.sleep(for: delay)) != nil else { return }
      guard let self, let index = self.index(of: id) else { return }
      self.entries[index].showsProgress = true
    }
  }

  private func index(of id: UUID) -> Int? {
    entries.firstIndex { $0.message.id == id }
  }

  private func uploadOutcome(for id: UUID) -> UploadOutcome? {
    guard let entry = entries.first(where: { $0.message.id == id }) else { return .withdrawn }
    return Self.uploadOutcome(of: attachments.sentAttachments(entry.attachmentIDs), expected: entry.attachmentIDs)
  }

  private static func settled(_ readiness: Readiness) -> Readiness? {
    switch readiness {
    case .waiting, .startingMachine: nil
    case .ready, .failed: readiness
    }
  }

  private static func uploadOutcome(of sent: [ComposerAttachment], expected ids: [UUID]) -> UploadOutcome? {
    guard sent.count == ids.count else { return .failed("An attachment was removed before it was sent.") }
    if let failure = sent.lazy.compactMap(uploadFailure).first { return .failed(failure) }

    let uploaded = sent.compactMap { attachment -> Attachment? in
      guard case let .uploaded(ref) = attachment.state else { return nil }
      return ref.attachment
    }
    return uploaded.count == sent.count ? .uploaded(uploaded) : nil
  }

  private static func uploadFailure(of attachment: ComposerAttachment) -> String? {
    guard case let .failed(message) = attachment.state else { return nil }
    return "Couldn’t upload “\(attachment.name)”. \(message)"
  }
}
