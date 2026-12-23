import CodevisorCore
import Foundation
import Testing

@testable import CodevisorUI

@MainActor
struct GitHubSignOutTests {
  private let route = "/v1/plugins/agent/accounts"

  @Test("Personal sign-out requests uninstall and keeps the warning through account refresh")
  func personalSignOut() async throws {
    let transport = SetupTransport()
    let model = try makeModel(transport)
    let account = try await load(model, transport: transport, kind: "user")
    let deletion = "DELETE \(route)/acct"
    transport.respond(deletion, with: #"{"removed":true,"personalGitHubInstallation":"unconfirmed"}"#)
    await model.remove(account)
    await model.reload()

    #expect(transport.queries(sentTo: deletion) == ["uninstallPersonalGitHub=true"])
    #expect(model.accounts.isEmpty)
    #expect(model.accountMessage?.contains("GitHub Settings") == true)
  }

  @Test("A login with only organization access signs out without an uninstall request")
  func organizationSignOut() async throws {
    let transport = SetupTransport()
    let model = try makeModel(transport)
    let account = try await load(model, transport: transport, kind: "organization")
    let deletion = "DELETE \(route)/acct"
    transport.respond(deletion, with: #"{"removed":true}"#)
    await model.remove(account)

    #expect(transport.queries(sentTo: deletion) == [""])
    #expect(model.accounts.isEmpty && model.accountMessage == nil)
  }

  private func makeModel(_ transport: SetupTransport) throws -> PluginAccountsModel {
    let server = try JSONDecoder().decode(
      ServerMcpServer.self,
      from: Data(
        """
        {"id":"agent","name":"GitHub","transport":"stdio","args":[],"enabled":true,"authType":"none",\
        "connectionState":"connected","toolCount":0,"catalogId":"dev.codevisor/github","createdAt":"","updatedAt":""}
        """.utf8))
    let client = CodevisorServerClient(config: CodevisorServerConfig(requestTransport: transport))
    let spec = ServerPluginAccountSpec(label: "GitHub account", oauth: ServerPluginOAuthSpec(provider: "github-plugin"))
    return PluginAccountsModel(server: server, client: client, spec: spec)
  }

  private func load(
    _ model: PluginAccountsModel, transport: SetupTransport, kind: String
  ) async throws -> ServerPluginAccount {
    transport.respond(
      "GET \(route)",
      with: """
        {"accounts":[{"id":"acct","plugin":"dev.codevisor/github","identity":"alice","method":"oauth2",\
        "values":{},"secretsSet":[],"status":"ok","createdAt":"","githubInstallations":[\
        {"id":"14","login":"owner","kind":"\(kind)","repositorySelection":"all","suspended":false}]}]}
        """)
    await model.load()
    transport.respond("GET \(route)", with: #"{"accounts":[]}"#)
    return try #require(model.accounts.first)
  }
}
