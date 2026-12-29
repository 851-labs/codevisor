import CodevisorCore
import CodevisorUI
import SwiftUI

struct IOSInstallationCard: View {
  let title: String
  let sessionId: UUID
  let buildId: UUID
  let machineId: String
  let inBotConversation: Bool

  @Environment(AppEnvironment.self) private var environment
  @Environment(\.transcriptInvalidateRowMeasurement) private var invalidateRowMeasurement
  @State private var state: StateOfDownload = .preparing
  @State private var attempt = 0

  private enum StateOfDownload: Equatable {
    case preparing
    case ready
    case failed(String)
  }

  var body: some View {
    TranscriptQuestionContainer(inBotConversation: inBotConversation) {
      VStack(alignment: .leading, spacing: 12) {
        Label(title, systemImage: "iphone").font(.headline)
        switch state {
        case .preparing:
          HStack {
            ProgressView()
            Text("Preparing your private download…")
          }
        case .ready:
          Text("Open the private download in Safari and confirm the installation in iOS.")
            .foregroundStyle(.secondary)
          Button("Install on iPhone") { Task { await install() } }
            .buttonStyle(.borderedProminent)
        case let .failed(reason):
          Text(reason).foregroundStyle(.secondary)
          Button("Check again") { attempt += 1 }.buttonStyle(.bordered)
        }
      }
    }
    .task(id: attempt) { await checkDownload() }
    .onChange(of: state) { _, _ in invalidateRowMeasurement?() }
  }

  private func download() async throws -> URL? {
    let client = environment.machines.client(for: machineId)
    return try await client.iosInstallation(sessionId: sessionId, buildId: buildId)
  }

  private func checkDownload() async {
    state = .preparing
    do {
      while try await download() == nil {
        try await Task.sleep(for: .seconds(2))
      }
      state = .ready
    } catch {
      if !Task.isCancelled { state = .failed(error.localizedDescription) }
    }
  }

  private func install() async {
    do {
      guard let url = try await download() else {
        attempt += 1
        return
      }
      if !(await UIApplication.shared.open(url)) {
        state = .failed("Couldn’t open the installation page.")
      }
    } catch {
      state = .failed(error.localizedDescription)
    }
  }
}
