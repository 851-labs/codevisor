import Foundation

struct MacHostFailure: LocalizedError {
  let message: String
  let code: String?

  init(_ message: String, code: String? = nil) {
    self.message = message
    self.code = code
  }

  var errorDescription: String? { message }
}
