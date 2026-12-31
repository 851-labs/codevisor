public extension CodevisorServerClienting {
  func feed(before: String?, limit: Int) async throws -> ServerFeedPage {
    ServerFeedPage(threads: [])
  }

  func feedPeople() async throws -> [ServerFeedPerson] {
    []
  }

  func feedThread(postId: String) async throws -> ServerFeedThread {
    throw CodevisorServerClientError.invalidResponse
  }

  func createFeedPost(_ request: ServerCreateFeedPostRequest) async throws -> ServerCreatedFeedPost {
    throw CodevisorServerClientError.invalidResponse
  }

  func setFeedPostLiked(id: String, _ liked: Bool) async throws -> ServerFeedPost {
    throw CodevisorServerClientError.invalidResponse
  }

  func deleteFeedPost(id: String) async throws {
    throw CodevisorServerClientError.invalidResponse
  }
}
