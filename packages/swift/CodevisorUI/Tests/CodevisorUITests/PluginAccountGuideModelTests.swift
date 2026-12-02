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

    setup.setValue(.string("nope"), for: "secret")
    #expect(setup.errorMessage == "That isn't a Signing Secret.")
    setup.setValue(.string("abc123"), for: "secret")
    #expect(setup.errorMessage == nil)
  }

  @Test("Connecting from one form names the rejected field until it's edited")
  func singleFormConnectNamesRejectedField() async throws {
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

    setup.setValue(.string("nope"), for: "secret")
    #expect(!setup.canConnect)
    setup.setValue(.string("xoxp-1"), for: "token")
    #expect(setup.canConnect && setup.stepIndex == 0)

    #expect(await setup.connect() == nil)
    #expect(setup.rejectedFieldKey == "secret" && setup.errorMessage == "That isn't a Signing Secret.")

    setup.setValue(.string("abc123"), for: "secret")
    #expect(setup.rejectedFieldKey == nil && setup.errorMessage == nil)
  }

  @Test("Continuing opens a step's link and moves on, then connects on the last step")
  func guidedSetupContinues() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/mcp-1/accounts/acct-new/guide", with: Self.resolvedGuide)
    let spec = try JSONDecoder().decode(ServerPluginAccountSpec.self, from: Data(Self.guidedSpec.utf8))
    let setup = PluginAccountGuideModel(
      spec: spec, serverId: "mcp-1", client: client(transport), accountId: "acct-new")
    await setup.load()
    var opened: [URL] = []

    #expect(!setup.hasProgress)
    #expect(setup.primaryAction == .openLink(title: "Open", url: URL(string: "https://g.example/new?x=1")!))
    #expect(await setup.continueSetup { opened.append($0) } == nil)

    #expect(opened == [URL(string: "https://g.example/new?x=1")!])
    #expect(setup.stepIndex == 1 && setup.primaryAction == .connect && setup.hasProgress)
  }

  @Test("A guide that needs Codevisor Cloud starts with a sign-in step, then checks it off and carries on")
  func guidedSetupNeedsCloud() async throws {
    let transport = SetupTransport()
    transport.respond(
      "GET /v1/plugins/mcp-1/accounts/acct-new/guide",
      with: #"{"error":"Sign in.","code":"cloudSignInRequired","details":{"step":"#
        + #"{"title":"Sign in to Codevisor Cloud","detail":"Slack sends events through Cloud.","fields":[]}}}"#,
      status: 409)
    let spec = try JSONDecoder().decode(ServerPluginAccountSpec.self, from: Data(Self.guidedSpec.utf8))
    let setup = PluginAccountGuideModel(
      spec: spec, serverId: "mcp-1", client: client(transport), accountId: "acct-new")

    await setup.load()
    #expect(setup.steps.map(\.title) == ["Sign in to Codevisor Cloud", "Create the app", "Paste the token"])
    #expect(setup.isOnCloudSignInStep && setup.isFirstStep && !setup.canContinue && setup.loadError == nil)

    transport.respond("GET /v1/plugins/mcp-1/accounts/acct-new/guide", with: Self.resolvedGuide)
    await setup.load()
    #expect(setup.steps.count == 3 && setup.stepIndex == 1 && setup.isFinished(stepAt: 0))
    #expect(setup.isFirstStep && setup.canContinue && !setup.canRevisit(stepAt: 0))
  }

  @Test("A guide shows only its own steps when Codevisor Cloud is already signed in")
  func guidedSetupSignedIn() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/mcp-1/accounts/acct-new/guide", with: Self.resolvedGuide)
    let spec = try JSONDecoder().decode(ServerPluginAccountSpec.self, from: Data(Self.guidedSpec.utf8))
    let setup = PluginAccountGuideModel(
      spec: spec, serverId: "mcp-1", client: client(transport), accountId: "acct-new")

    await setup.load()

    #expect(setup.steps.map(\.title) == ["Create the app", "Paste the token"] && setup.stepIndex == 0)
  }

  @Test("A link after the address step opens for the address the user entered")
  func guidedSetupLinkUsesEarlierField() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/mcp-1/accounts/acct-new/guide", with: Self.addressFirstGuide)
    let spec = try JSONDecoder().decode(ServerPluginAccountSpec.self, from: Data(Self.addressFirstSpec.utf8))
    let setup = PluginAccountGuideModel(
      spec: spec, serverId: "mcp-1", client: client(transport), accountId: "acct-new")
    await setup.load()
    var opened: [URL] = []

    #expect(!setup.canContinue)
    setup.setValue(.string(" Dana+work@gmail.com "), for: "email")
    #expect(await setup.continueSetup { opened.append($0) } == nil)
    #expect(await setup.continueSetup { opened.append($0) } == nil)

    #expect(opened == [URL(string: "https://myaccount.google.com/apppasswords?authuser=Dana%2Bwork%40gmail.com")!])
    #expect(setup.stepIndex == 2 && setup.primaryAction == .connect)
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

  private static let addressFirstSpec = """
    {"label":"Gmail account","fields":[{"key":"email","label":"Gmail address","type":"email","required":true},\
    {"key":"appPassword","label":"App password","type":"secret","required":true}],\
    "guide":{"title":"Connect Gmail","summary":"s","steps":[]}}
    """

  private static let addressFirstGuide = """
    {"accountId":"acct-new","title":"Connect Gmail","summary":"s","steps":[\
    {"title":"Gmail address","detail":"d","fields":["email"]},\
    {"title":"Create an app password","detail":"d",\
    "link":{"title":"Create","url":"https://myaccount.google.com/apppasswords?authuser={{fields.email}}"},"fields":[]},\
    {"title":"App password","detail":"d","fields":["appPassword"]}]}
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
