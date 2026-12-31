import Foundation
import MarkdownCore

@MainActor
public final class TranscriptActiveProjectionWorker {
  public struct Request: Equatable, Sendable {
    public let revision: UInt64
    public let projectedID: UUID
    public let item: ConversationItem
    public let waitingOnBackgroundTask: String?

    public init(
      revision: UInt64,
      projectedID: UUID,
      item: ConversationItem,
      waitingOnBackgroundTask: String?
    ) {
      self.revision = revision
      self.projectedID = projectedID
      self.item = item
      self.waitingOnBackgroundTask = waitingOnBackgroundTask
    }
  }

  public struct Output: Sendable {
    public let request: Request
    public let rows: [TranscriptPresentationRow]
  }

  typealias Projector = @Sendable (Request) async -> [TranscriptPresentationRow]

  private let worker: LatestValuePreparationWorker<Request, [TranscriptPresentationRow]>

  public convenience init() {
    self.init { request in
      TranscriptActiveRowProjection.rows(
        for: request.item,
        projectedID: request.projectedID,
        waitingOnBackgroundTask: request.waitingOnBackgroundTask
      )
    }
  }

  init(projector: @escaping Projector) {
    worker = LatestValuePreparationWorker(prepare: projector)
  }

  public func submit(_ request: Request, completion: @escaping @MainActor (Output) -> Void) {
    worker.submit(request) { request, result in
      if case let .success(rows) = result { completion(Output(request: request, rows: rows)) }
    }
  }

  public func cancel() { worker.cancel() }
}
