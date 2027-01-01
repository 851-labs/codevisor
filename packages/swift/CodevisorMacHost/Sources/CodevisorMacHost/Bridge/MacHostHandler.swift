import Foundation

protocol MacHostHandler: Sendable {
  init(dataDirectory: URL)
  func handle(_ message: Data) async throws -> Data
  func disconnected(sessionIDs: Set<String>) async
  func stop() async
}

struct MacHostFailure: LocalizedError {
  let message: String
  let code: String?

  init(_ message: String, code: String? = nil) {
    self.message = message
    self.code = code
  }

  var errorDescription: String? { message }
}
