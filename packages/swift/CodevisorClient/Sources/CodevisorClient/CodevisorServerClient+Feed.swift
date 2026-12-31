import Foundation

extension CodevisorServerClient {
  public func feed(before: String?, limit: Int) async throws -> ServerFeedPage {
    var components = URLComponents()
    components.path = "/v1/feed"
    components.queryItems = [URLQueryItem(name: "limit", value: String(limit))]
    if let before { components.queryItems?.append(URLQueryItem(name: "before", value: before)) }
    guard let path = components.string else { throw CodevisorServerClientError.invalidURL("feed") }
    return try await get(path)
  }

  public func feedPeople() async throws -> [ServerFeedPerson] {
    let answer: ServerFeedPeople = try await get("/v1/feed/people")
    return answer.people
  }

  public func feedThread(postId: String) async throws -> ServerFeedThread {
    try await get("/v1/feed/posts/\(pathComponent(postId))")
  }

  public func createFeedPost(_ request: ServerCreateFeedPostRequest) async throws -> ServerCreatedFeedPost {
    try await send("/v1/feed/posts", method: "POST", body: request)
  }

  public func setFeedPostLiked(id: String, _ liked: Bool) async throws -> ServerFeedPost {
    try await send(
      "/v1/feed/posts/\(pathComponent(id))/like", method: "PUT", body: ServerLikeFeedPostRequest(liked: liked))
  }

  public func deleteFeedPost(id: String) async throws {
    try await sendNoResponse("/v1/feed/posts/\(pathComponent(id))", method: "DELETE")
  }
}
