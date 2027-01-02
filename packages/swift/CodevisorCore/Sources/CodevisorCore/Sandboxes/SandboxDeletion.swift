import Foundation

struct SandboxDeletion {
  static let looks: [Duration] = [.seconds(2), .seconds(5)] + Array(repeating: .seconds(10), count: 30)

  struct Refused: Error {
    let explanation: String
  }

  let owner: any SandboxClienting
  let sandboxId: String

  func finish(looking looks: [Duration]) async throws {
    try await owner.destroySandbox(id: sandboxId, discardingChats: true)
    for delay in looks {
      try await Task.sleep(for: delay)
      guard let listed = try? await owner.sandboxes() else { continue }
      guard let sandbox = listed.first(where: { $0.id == sandboxId }), sandbox.resolvedState != .archived
      else { return }
      if sandbox.resolvedState != .destroying, let explanation = sandbox.backupError {
        throw Refused(explanation: explanation)
      }
    }
  }
}
