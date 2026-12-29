import Foundation
import Testing

@testable import CodevisorClient

@Suite("Cloud sandbox setup from a signed-in app")
struct CloudSandboxEnvironmentTests {
  @Test("Saving a repository preserves the other Cloud projects and leaves computer projects out of the upload")
  func project() async throws {
    let cloud = CloudSandboxClient { method, path, data in
      if method == "GET", path == "/api/sandbox-projects" {
        let listed = """
          {"projects":[{"id":"saved","name":"Saved","machineId":"codevisor-cloud"},
                       {"id":"mac","name":"Computer","machineId":"cloud:mac"}]}
          """
        return (Data(listed.utf8), 200)
      }
      #expect(method == "PUT")
      #expect(path == "/api/sandbox-environment/projects")
      let body = try JSONDecoder().decode([String: [[String: String]]].self, from: try #require(data))
      let projects = try #require(body["projects"])
      #expect(projects.count == 2)
      #expect(projects.first == ["id": "saved", "name": "Saved"])
      #expect(projects.last?["repoUrl"] == "https://github.com/example/project")
      #expect(projects.last?["id"].flatMap(UUID.init(uuidString:)) != nil)
      return (Data(), 204)
    }
    try await cloud.addSandboxProject(name: "Example", repoUrl: "https://github.com/example/project")
  }

  @Test("GitHub token writes cannot erase a different Git host", arguments: [false, true])
  func github(otherHost: Bool) async throws {
    let cloud = CloudSandboxClient { method, path, body in
      if method == "GET", path == "/api/sandbox-environment" {
        let host = otherHost ? "git.example.org" : "github.com"
        return (Data(#"{"signIns":[],"plugins":[],"gitHosts":["\#(host)"]}"#.utf8), 200)
      }
      #expect(!otherHost)
      #expect(method == "PUT")
      #expect(path == "/api/sandbox-environment/git")
      let payload = try JSONDecoder().decode([String: [[String: String]]].self, from: try #require(body))
      #expect(payload["signIns"] == [["host": "github.com", "token": "sample"]])
      return (Data(), 204)
    }
    if otherHost {
      await #expect(throws: CodevisorServerClientError.self) { try await cloud.saveGitHubToken("sample") }
    } else {
      try await cloud.saveGitHubToken("sample")
    }
  }

  @Test("The MCP token travels in the request body and a rejected write never surfaces an echoed secret")
  func remotePlugin() async throws {
    let cloud = CloudSandboxClient { method, path, data in
      #expect(method == "PUT")
      #expect(path == "/api/sandbox-environment/plugins/Fal%20%2F%20Work")
      let body = try JSONDecoder().decode([String: String].self, from: try #require(data))
      #expect(body == ["url": "https://fal.example/mcp", "bearerToken": "sample"])
      return (Data("echoed sample".utf8), 400)
    }
    do {
      try await cloud.saveSandboxPlugin(name: "Fal / Work", url: "https://fal.example/mcp", bearerToken: "sample")
      Issue.record("The failed write should throw")
    } catch CodevisorServerClientError.httpStatus(400, let message) {
      #expect(message.isEmpty)
    }
  }

  @Test(
    "Reject credentials in URLs and insecure endpoints before sending a token",
    arguments: ["http://fal.example/mcp", "https://name:secret@fal.example", "https://fal.example/?key=secret"])
  func invalidEndpoint(_ url: String) async {
    let cloud = CloudSandboxClient { _, _, _ in
      Issue.record("Invalid endpoint reached Cloud")
      return (Data(), 400)
    }
    await #expect(throws: CodevisorServerClientError.self) {
      try await cloud.saveSandboxPlugin(name: "Fal", url: url, bearerToken: "sample")
    }
  }

  @Test("A bundled account uses the catalog identity, installs before saving and can be replaced and revoked")
  func bundledPlugin() async throws {
    let requests = BundledRequests()
    let cloud = CloudSandboxClient { method, path, data in try await requests.reply(method, path, data) }
    let plugins = try await cloud.bundledSandboxPlugins()
    let plugin = try #require(plugins.first)
    #expect(plugins.count == 1)
    #expect(plugin.accounts.fields.first?.isSecret == true)
    try await cloud.savePluginAccount(
      for: plugin, replacing: nil, label: "Work", values: ["key": "sample"], accessToken: "")
    let accounts = try await cloud.pluginAccounts(for: plugin)
    let account = try #require(accounts.first)
    try await cloud.savePluginAccount(
      for: plugin, replacing: account.id, label: "Work", values: ["key": "sample"], accessToken: "")
    try await cloud.revokePluginAccount(account, for: plugin)
    #expect(await requests.writes == ["install", "POST", "install", "PUT", "DELETE"])
  }
}

private actor BundledRequests {
  private(set) var writes: [String] = []

  func reply(_ method: String, _ path: String, _ data: Data?) throws -> (Data, Int) {
    let plugin = "/api/sandbox-environment/plugins/Example"
    let account = #"{"id":"one","plugin":"dev.codevisor/example","label":"Work"}"#
    if path == "/v0/servers" {
      let catalog = """
        {"servers":[{"server":{"name":"other/plugin"}},{"server":{"name":"dev.codevisor/example","title":"Example",
         "_meta":{"dev.codevisor/plugin":{"bundled":"example","accounts":{"label":"Key",
           "fields":[{"key":"key","label":"Key","type":"secret","required":true}]}}}}}]}
        """
      return (Data(catalog.utf8), 200)
    }
    if path == plugin, method == "PUT" {
      writes.append("install")
      let body = try JSONSerialization.jsonObject(with: try #require(data)) as? [String: Any]
      #expect(body?["catalogId"] as? String == "dev.codevisor/example")
      #expect(body?["enabled"] as? Bool == true)
      return (Data(#"{"name":"Example","enabled":true}"#.utf8), 200)
    }
    let member = method == "PUT" || method == "DELETE"
    #expect(path == plugin + (member ? "/accounts/one" : "/accounts"))
    if method == "GET" { return (Data(#"{"accounts":[\#(account)]}"#.utf8), 200) }
    writes.append(method)
    if method == "DELETE" { return (Data(), 204) }
    let body = try JSONSerialization.jsonObject(with: try #require(data)) as? [String: Any]
    #expect(body?["catalogId"] as? String == "dev.codevisor/example")
    #expect(body?["values"] as? [String: String] == ["key": "sample"])
    #expect(body?["accessToken"] == nil)
    return (Data(account.utf8), 200)
  }
}
