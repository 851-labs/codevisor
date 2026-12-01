import CodevisorCore
import Foundation
import Testing

@testable import CodevisorUI

@MainActor
struct PluginAccountGuideModelTests {
  @Test("A rejected field sends the guide back to the step that asks for it, with Slack's reason there")
  func guidedSetupReturnsToRejectedField() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/mcp-1/accounts/acct-new/guide", with: Self.twoFieldGuide)
    transport.respond(
      "POST /v1/plugins/mcp-1/accounts",
      with: #"{"error":"That isn't a Signing Secret.","code":"accountFieldInvalid","details":{"key":"secret"}}"#,
      status: 400)
    let spec = try JSONDecoder().decode(ServerPluginAccountSpec.self, from: Data(Self.twoFieldSpec.utf8))
    let setup = PluginAccountGuideModel(
      spec: spec, serverId: "mcp-1", client: client(transport), accountId: "acct-new")
    await setup.load()
    setup.draft.values["secret"] = .string("nope")
    setup.goForward()
    setup.draft.values["token"] = .string("xoxp-1")

    #expect(await setup.save() == nil)

    #expect(setup.stepIndex == 0 && setup.furthestStepIndex == 1)
    #expect(setup.errorMessage == "That isn't a Signing Secret.")
  }

  @Test("A guide that needs a webhook URL asks for Codevisor Cloud when signed out")
  func guidedSetupNeedsCloud() async throws {
    let transport = SetupTransport()
    transport.respond(
      "GET /v1/plugins/mcp-1/accounts/acct-new/guide",
      with: #"{"error":"Sign in to Codevisor Cloud to set up this account.","code":"cloudSignInRequired"}"#,
      status: 409)
    let spec = try JSONDecoder().decode(ServerPluginAccountSpec.self, from: Data(Self.guidedSpec.utf8))
    let setup = PluginAccountGuideModel(
      spec: spec, serverId: "mcp-1", client: client(transport), accountId: "acct-new")

    await setup.load()
    #expect(setup.needsCloudSignIn && !setup.canContinue)

    transport.respond("GET /v1/plugins/mcp-1/accounts/acct-new/guide", with: Self.resolvedGuide)
    await setup.load()
    #expect(!setup.needsCloudSignIn && setup.loadError == nil && setup.canContinue)
  }

  private func client(_ transport: SetupTransport) -> CodevisorServerClient {
    CodevisorServerClient(config: CodevisorServerConfig(requestTransport: transport))
  }

  private static let guidedSpec = """
    {"label":"Grafana instance","fields":[{"key":"token","label":"Token","type":"secret","required":true}],\
    "guide":{"title":"Connect Grafana","summary":"Make a token.","steps":[{"title":"Create the app","detail":"d",\
    "link":{"title":"Open","url":"https://g.example/new","query":{"manifest_json":{"url":"{{ingress.hooks}}"}}}},\
    {"title":"Paste the token","detail":"d","fields":["token"]}]}}
    """

  private static let resolvedGuide = """
    {"accountId":"acct-new","title":"Connect Grafana","summary":"Make a token.","steps":[\
    {"title":"Create the app","detail":"d","link":{"title":"Open","url":"https://g.example/new?x=1"},"fields":[]},\
    {"title":"Paste the token","detail":"d","fields":["token"]}]}
    """

  private static let twoFieldSpec = """
    {"label":"Slack workspace","fields":[{"key":"secret","label":"Secret","type":"secret","required":true},\
    {"key":"token","label":"Token","type":"secret","required":true}],\
    "guide":{"title":"Connect Slack","summary":"s","steps":[{"title":"Secret","detail":"d","fields":["secret"]},\
    {"title":"Token","detail":"d","fields":["token"]}]}}
    """

  private static let twoFieldGuide = """
    {"accountId":"acct-new","title":"Connect Slack","summary":"s","steps":[\
    {"title":"Secret","detail":"d","fields":["secret"]},{"title":"Token","detail":"d","fields":["token"]}]}
    """
}
