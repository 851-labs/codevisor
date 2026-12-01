import Foundation

public enum ServerPluginAccountRefusal {
  public static func fieldKey(in error: any Error) -> String? {
    guard case let CodevisorServerClientError.httpStatus(_, body) = error,
      let reply = try? JSONDecoder().decode(FieldRefused.self, from: Data(body.utf8)),
      reply.code == "accountFieldInvalid"
    else { return nil }
    return reply.details.key
  }

  public static func cloudSignInStep(in error: any Error) -> ServerPluginAccountGuide.Step? {
    guard case let CodevisorServerClientError.httpStatus(_, body) = error,
      let reply = try? JSONDecoder().decode(CloudSignInRequired.self, from: Data(body.utf8)),
      reply.code == "cloudSignInRequired"
    else { return nil }
    return reply.details?.step
      ?? ServerPluginAccountGuide.Step(title: "Sign in to Codevisor Cloud", detail: reply.error ?? "")
  }
}

private struct CloudSignInRequired: Decodable {
  struct Details: Decodable {
    var step: ServerPluginAccountGuide.Step?
  }

  var code: String
  var error: String?
  var details: Details?
}

private struct FieldRefused: Decodable {
  struct Details: Decodable {
    var key: String
  }

  var code: String
  var details: Details
}
