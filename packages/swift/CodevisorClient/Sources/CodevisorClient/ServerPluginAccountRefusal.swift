import Foundation

public enum ServerPluginAccountRefusal {
  public static func fieldKey(in error: any Error) -> String? {
    guard case let CodevisorServerClientError.httpStatus(_, body) = error,
      let reply = try? JSONDecoder().decode(FieldRefused.self, from: Data(body.utf8)),
      reply.code == "accountFieldInvalid"
    else { return nil }
    return reply.details.key
  }

  public static func needsCloudSignIn(_ error: any Error) -> Bool {
    serverErrorCode(error) == "cloudSignInRequired"
  }
}

private struct FieldRefused: Decodable {
  struct Details: Decodable {
    var key: String
  }

  var code: String
  var details: Details
}
