import Foundation

extension CodevisorServerClient {
  public func screenSharing(_ request: ServerScreenSharingRequest) async throws -> ServerScreenSharingReply {
    try await send("/v1/screen-sharing", method: "POST", body: request)
  }

  public func screenSharingVNCSocket(displayId: String) throws -> any ServerWebSocketConnecting {
    var query = URLComponents()
    query.queryItems = [URLQueryItem(name: "displayId", value: displayId)]
    let path = "/v1/screen-sharing/vnc/socket?\(query.percentEncodedQuery ?? "")"
    var request = URLRequest(url: try websocketURL(for: path))
    applyAuthorization(to: &request)
    return webSocketTransport.connect(request, maximumMessageSize: 1 << 20)
  }

  public func livePreviewSocket(sessionId: UUID) throws -> any ServerWebSocketConnecting {
    var query = URLComponents()
    query.queryItems = [URLQueryItem(name: "sessionId", value: sessionId.uuidString.lowercased())]
    let path = "/v1/live-preview/socket?\(query.percentEncodedQuery ?? "")"
    var request = URLRequest(url: try websocketURL(for: path))
    applyAuthorization(to: &request)
    return webSocketTransport.connect(request, maximumMessageSize: 8 << 20)
  }
}

public extension CodevisorServerClienting {
  var isReconnecting: Bool { false }

  func screenSharing(_ request: ServerScreenSharingRequest) async throws -> ServerScreenSharingReply {
    throw CodevisorServerClientError.httpStatus(
      501, "Screen Sharing requires an updated Codevisor app on the host Mac.")
  }

  func screenSharingVNCSocket(displayId: String) throws -> any ServerWebSocketConnecting {
    throw CodevisorServerClientError.httpStatus(501, "This machine has no VNC display.")
  }

  func livePreviewSocket(sessionId: UUID) throws -> any ServerWebSocketConnecting {
    throw CodevisorServerClientError.httpStatus(501, "This machine has no live preview.")
  }
}
