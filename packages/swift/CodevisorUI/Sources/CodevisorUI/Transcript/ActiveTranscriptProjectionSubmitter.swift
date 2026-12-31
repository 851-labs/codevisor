import CodevisorCore
import SwiftUI
import TranscriptKit

struct ActiveTranscriptProjectionSubmitter: View {
  let controller: SessionController
  let projectedID: UUID?
  let worker: TranscriptActiveProjectionWorker
  let staging: ActiveTranscriptProjectionStaging

  var body: some View {
    let key = ActiveTranscriptProjectionKey(controller: controller, projectedID: projectedID)
    Color.clear
      .task(id: Submission(key: key, staging: ObjectIdentifier(staging))) { submit(key) }
  }

  private struct Submission: Hashable {
    let key: ActiveTranscriptProjectionKey
    let staging: ObjectIdentifier
  }

  private func submit(_ key: ActiveTranscriptProjectionKey) {
    staging.latestKey = key
    guard let projectedID,
      let item = TranscriptActiveItemResolver.resolve(
        projectedID: projectedID,
        live: controller.activeItem,
        settled: controller.settledConversation
      )
    else { return stageEmptyProjection(key) }

    let request = TranscriptActiveProjectionWorker.Request(
      revision: key.revision,
      projectedID: projectedID,
      item: item,
      waitingOnBackgroundTask: key.waitingDescription
    )
    worker.submit(request) { output in
      staging.ready = ActiveTranscriptReadyProjection(
        key: key,
        rows: output.rows,
        restorationID: TranscriptStreamingTextIdentity.restorationID(for: output.request.item)
      )
      controller.presentationClock.requestFrame()
    }
  }

  private func stageEmptyProjection(_ key: ActiveTranscriptProjectionKey) {
    worker.cancel()
    staging.ready = ActiveTranscriptReadyProjection(key: key, rows: [])
    controller.presentationClock.requestFrame()
  }
}
