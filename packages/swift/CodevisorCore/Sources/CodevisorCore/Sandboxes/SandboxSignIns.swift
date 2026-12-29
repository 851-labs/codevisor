import CodevisorClient
import Foundation
import Observation

@Observable
@MainActor
public final class SandboxSignIns {
  public enum State: Equatable {
    case loading
    case ready(CloudSandboxEnvironment)
    case failed
  }

  public private(set) var state: State = .loading
  @ObservationIgnored private var revision = 0

  public var selected: [CloudSandboxSignIn] {
    guard case let .ready(environment) = state else { return [] }
    return environment.signIns.filter { $0.selected == true && CloudSandboxHarness(rawValue: $0.harnessId) != nil }
  }

  public func reset() {
    revision += 1
    state = .loading
  }

  public func refresh(using cloud: CloudSandboxClient) async {
    let started = revision
    let environment = try? await cloud.sandboxEnvironment()
    guard !Task.isCancelled, started == revision else { return }
    state = environment.map(State.ready) ?? .failed
  }

  public func save(_ apiKey: String, for harness: CloudSandboxHarness, using cloud: CloudSandboxClient) async throws {
    let key = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty, case var .ready(environment) = state else { throw CodevisorServerClientError.invalidResponse }
    let started = revision
    let saved = try await cloud.saveSandboxAPIKey(key, for: harness)
    guard started == revision else { throw CancellationError() }
    revision += 1
    environment.signIns = selected.filter { $0.harnessId != saved.harnessId } + [saved]
    state = .ready(environment)
  }
}
