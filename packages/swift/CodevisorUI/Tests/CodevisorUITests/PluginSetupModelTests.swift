import ACPKit
import CodevisorCore
import CodevisorTestSupport
import Foundation
import Synchronization
import Testing

@testable import CodevisorUI

@MainActor
struct PluginSetupModelTests {
  @Test("A fields plugin's card opens the connect sheet to install, then to connect, then reads ready")
  func fieldsPluginSteps() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/catalog/grafana", with: Self.grafanaEntry)
    transport.respond("GET /v1/mcps", with: "[]")
    let model = PluginSetupModel(request: try Self.request(auth: "fields"), client: Self.client(transport))

    #expect(model.step == .checking)
    await model.refresh()
    #expect(model.step == .install)
    #expect(model.canAct)

    await model.performPrimaryAction()
    #expect(model.connecting?.entry.id == "grafana" && model.connecting?.installed == nil)

    model.connecting = nil
    transport.respond("GET /v1/mcps", with: "[\(Self.server(authType: "none", state: "connected"))]")
    transport.respond("GET /v1/plugins/mcp-1/accounts", with: #"{"accounts":[]}"#)
    await model.refresh()
    #expect(model.step == .signIn)
    #expect(model.canAct)

    await model.performPrimaryAction()
    #expect(model.connecting?.installed?.id == "mcp-1")
    #expect(model.addingAccount == nil)

    transport.respond("GET /v1/plugins/mcp-1/accounts", with: #"{"accounts":[\#(Self.account)]}"#)
    await model.refresh()
    #expect(model.step == .ready)
    #expect(!model.canAct)
  }

  @Test("An MCP card signs in on the chat's machine from the connect sheet and closes once it connects")
  func mcpSignInClosesOnConnect() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/catalog/grafana", with: Self.remoteEntry)
    transport.respond("GET /v1/mcps", with: "[\(Self.server(authType: "oauth", state: "needsAuthorization"))]")
    transport.respond(
      "POST /v1/mcps/mcp-1/oauth-start", with: #"{"authorizationUrl":"https://auth.example/authorize"}"#)
    let signIn = FakeWebSignIn()
    let model = PluginSetupModel(
      request: try Self.request(auth: "mcpOAuth"), client: Self.client(transport), webSignIn: signIn)
    await model.refresh()
    #expect(model.step == .signIn)
    #expect(model.canAct)

    let connected = Task {
      try await Self.finishConnectSheet(
        of: model, client: Self.client(transport), signIn: signIn, title: "Sign in with Grafana")
    }
    await signIn.presented.wait()
    #expect(signIn.urls.map { $0.path.hasPrefix("/v1/sign-in/") } == [true])
    await transport.requested("POST /v1/mcps/mcp-1/oauth-start").wait()
    await model.refresh()
    #expect(signIn.isOpen)

    transport.respond("GET /v1/mcps", with: "[\(Self.server(authType: "oauth", state: "connected"))]")
    await model.refresh()
    try #require(!signIn.isOpen)
    try await connected.value
    #expect(model.step == .ready)
  }

  @Test("Without Cloud on the chat's machine, the connect sheet signs in through this Mac's copy")
  func remoteCardSignsInLocally() async throws {
    let remote = SetupTransport()
    remote.respond("GET /v1/plugins/catalog/grafana", with: Self.remoteEntry)
    remote.respond("GET /v1/mcps", with: "[\(Self.server(authType: "oauth", state: "needsAuthorization"))]")
    let local = SetupTransport()
    local.respond(
      "GET /v1/mcps", with: "[\(Self.server(id: "local-mcp", authType: "oauth", state: "needsAuthorization"))]")
    local.respond(
      "POST /v1/mcps/local-mcp/oauth-start", with: #"{"authorizationUrl":"http://127.0.0.1:49361/authorize"}"#)
    let signIn = FakeWebSignIn()
    let localClient = Self.client(local)
    let remoteClient = Self.lanClient(remote)
    let model = PluginSetupModel(
      request: try Self.request(auth: "mcpOAuth"), client: remoteClient,
      signInRoute: { .thisMac(localClient) }, webSignIn: signIn)
    await model.refresh()

    let connected = Task {
      try await Self.finishConnectSheet(of: model, client: remoteClient, signIn: signIn, title: "Sign in with Grafana")
    }
    await signIn.presented.wait()
    let handoff = try #require(signIn.urls.first)
    #expect(handoff.path.hasPrefix("/v1/sign-in/"))
    await local.requested("POST /v1/mcps/local-mcp/oauth-start").wait()
    let started = try #require(local.queries(sentTo: "POST /v1/mcps/local-mcp/oauth-start").first)
    #expect(started.contains("ticket=\(handoff.lastPathComponent)"))

    remote.respond("GET /v1/mcps", with: "[\(Self.server(authType: "oauth", state: "connected"))]")
    await model.refresh()
    try #require(!signIn.isOpen)
    try await connected.value
    #expect(model.step == .ready)
  }

  @Test(
    "A sign-in start cut off by a dropped connection, as right after the machine restarts, retries instead of failing")
  func signInRetriesDroppedConnection() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/catalog/grafana", with: Self.remoteEntry)
    transport.respond("GET /v1/mcps", with: "[\(Self.server(authType: "oauth", state: "needsAuthorization"))]")
    transport.respond(
      "POST /v1/mcps/mcp-1/oauth-start", with: #"{"authorizationUrl":"https://auth.example/authorize"}"#)
    transport.dropConnection(on: "POST /v1/mcps/mcp-1/oauth-start")
    let signIn = FakeWebSignIn()
    let client = Self.lanClient(transport)
    let model = PluginSetupModel(request: try Self.request(auth: "mcpOAuth"), client: client, webSignIn: signIn)
    await model.refresh()
    let server = try #require(model.server)
    let settled = TestSignal()

    let signingIn = Task {
      await model.signIn(
        to: server, browser: PluginSignInBrowser(client: client, pluginName: "Grafana", presenter: signIn))
      settled.signal()
    }
    Task {
      await signIn.presented.wait()
      settled.signal()
    }
    await settled.wait()

    #expect(signIn.urls.map(\.absoluteString) == ["https://auth.example/authorize"])
    #expect(transport.bodies(sentTo: "POST /v1/mcps/mcp-1/oauth-start").count == 2)
    #expect(model.errorMessage == nil)
    signIn.cancel()
    await signingIn.value
  }

  @Test("When the chat's machine isn't on Cloud and there's no Mac to sign in on, the card says what to do")
  func cardWithoutLocalMachine() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/catalog/grafana", with: Self.remoteEntry)
    transport.respond("GET /v1/mcps", with: "[\(Self.server(authType: "oauth", state: "needsAuthorization"))]")
    let signIn = FakeWebSignIn()
    let model = PluginSetupModel(
      request: try Self.request(auth: "mcpOAuth"), client: Self.client(transport),
      signInRoute: { .unavailable(machineName: "Studio") },
      webSignIn: signIn)
    await model.refresh()

    await model.performPrimaryAction()

    #expect(signIn.urls.isEmpty)
    #expect(model.connecting == nil)
    #expect(model.step == .signIn)
    #expect(model.errorMessage?.hasPrefix("Studio isn't signed in to Codevisor Cloud, so Grafana sign-in") == true)
  }

  @Test("A machine that could only finish sign-in on its own loopback callback says why, and no browser stays open")
  func crossDeviceRefusalIsShown() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/catalog/grafana", with: Self.remoteEntry)
    transport.respond("GET /v1/mcps", with: "[\(Self.server(authType: "oauth", state: "needsAuthorization"))]")
    transport.respond(
      "POST /v1/mcps/mcp-1/oauth-start", with: #"{"error":"Grafana uses your own OAuth client.","code":"x"}"#,
      status: 409)
    let signIn = FakeWebSignIn()
    let client = CodevisorServerClient(
      config: CodevisorServerConfig(baseURL: URL(string: "http://studio.local:4100")!, requestTransport: transport),
      isOnThisDevice: false)
    let model = PluginSetupModel(
      request: try Self.request(auth: "mcpOAuth"), client: client,
      signInRoute: { .machine(id: "studio", client: client) }, webSignIn: signIn)
    await model.refresh()
    let server = try #require(model.server)

    let browser = try PluginSignInRoute.machine(id: "studio", client: client).openBrowser(
      for: server, presenter: signIn)

    await model.signIn(to: server, browser: browser)

    #expect(transport.queries(sentTo: "POST /v1/mcps/mcp-1/oauth-start").map { $0.contains("crossDevice=1") } == [true])
    #expect(model.errorMessage == "Grafana uses your own OAuth client.")
    #expect(!signIn.isOpen)
  }

  @Test("A card that can't read the machine's plugins offers Retry and recovers")
  func cardRetriesAfterLoadFailure() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/catalog/grafana", with: Self.remoteEntry)
    transport.respond("GET /v1/mcps", with: #"{"error":"database busy"}"#, status: 503)
    let model = PluginSetupModel(request: try Self.request(auth: "mcpOAuth"), client: Self.client(transport))

    await model.refresh()
    #expect(model.step == .failed)
    #expect(model.canAct)
    #expect(model.errorMessage == "database busy")

    transport.respond("GET /v1/mcps", with: "[\(Self.server(authType: "oauth", state: "needsAuthorization"))]")
    await model.performPrimaryAction()
    #expect(model.step == .signIn)
    #expect(model.errorMessage == nil)
  }

  @Test("A plugin account sign-in sheet closes by itself once the new account shows up")
  func accountSignInClosesOnNewAccount() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/mcp-1/accounts", with: #"{"accounts":[]}"#)
    transport.respond(
      "POST /v1/plugins/mcp-1/accounts/oauth/start",
      with: #"{"flowId":"flow-1","authorizationUrl":"https://accounts.example/authorize"}"#)
    let signIn = FakeWebSignIn()
    let spec = ServerPluginAccountSpec(label: "Google account", oauth: ServerPluginOAuthSpec(provider: "google"))
    let server = try JSONDecoder().decode(
      ServerMcpServer.self, from: Data(Self.server(authType: "none", state: "connected").utf8))
    let accounts = PluginAccountsModel(server: server, client: Self.client(transport), spec: spec, webSignIn: signIn)
    await accounts.load()

    let signingIn = Task { await accounts.signIn() }
    await signIn.presented.wait()
    await accounts.reload()
    #expect(signIn.isOpen)

    transport.respond("GET /v1/plugins/mcp-1/accounts", with: #"{"accounts":[\#(Self.account)]}"#)
    await accounts.reload()
    try #require(!signIn.isOpen)
    await signingIn.value
    #expect(accounts.accounts.map(\.id) == ["acc-1"])
  }

  @Test("A sign-in that returns through the app's URL scheme hands the callback to the server")
  func accountSignInThroughAppScheme() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/mcp-1/accounts", with: #"{"accounts":[]}"#)
    transport.respond(
      "POST /v1/plugins/mcp-1/accounts/oauth/start",
      with: #"{"flowId":"flow-1","authorizationUrl":"https://linear.example/authorize"}"#)
    transport.respond("POST /v1/plugins/oauth/complete", with: #"{"completed":true}"#)
    let signIn = FakeWebSignIn()
    let spec = ServerPluginAccountSpec(label: "Linear workspace", oauth: ServerPluginOAuthSpec(provider: "linear"))
    let server = try JSONDecoder().decode(
      ServerMcpServer.self, from: Data(Self.server(authType: "none", state: "connected").utf8))
    let accounts = PluginAccountsModel(server: server, client: Self.client(transport), spec: spec, webSignIn: signIn)
    await accounts.load()

    let signingIn = Task { await accounts.signIn() }
    await signIn.presented.wait()
    let callback = try #require(URL(string: "codevisor://plugin-oauth?state=s.codevisor.n&code=c-1"))
    transport.respond("GET /v1/plugins/mcp-1/accounts", with: #"{"accounts":[\#(Self.account)]}"#)
    signIn.complete(with: callback)
    await signingIn.value

    let completions = transport.bodies(sentTo: "POST /v1/plugins/oauth/complete").map {
      try? JSONDecoder().decode(CompletionBody.self, from: Data($0.utf8)).callbackUrl
    }
    #expect(completions == [callback.absoluteString])
    #expect(accounts.accounts.map(\.id) == ["acc-1"])
  }

  @Test("A guided plugin opens its setup guide and saves the account under the guide's id")
  func guidedSetup() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/catalog/grafana", with: Self.guidedEntry)
    transport.respond("GET /v1/mcps", with: "[\(Self.server(authType: "none", state: "connected"))]")
    transport.respond("GET /v1/plugins/mcp-1/accounts", with: #"{"accounts":[]}"#)
    transport.respond("GET /v1/plugins/mcp-1/accounts/acct-new/guide", with: Self.resolvedGuide)
    transport.respond("POST /v1/plugins/mcp-1/accounts", with: Self.account)
    let model = PluginSetupModel(request: try Self.request(auth: "fields"), client: Self.client(transport))
    await model.refresh()

    try await Self.finishConnectSheet(of: model, client: Self.client(transport))
    #expect(model.guiding == nil)
    await model.connectSheetDismissed()
    let guide = try #require(model.guiding)

    let setup = PluginAccountGuideModel(
      spec: guide.spec, serverId: "mcp-1", client: Self.client(transport), accountId: "acct-new")
    #expect(setup.steps.map(\.title) == ["Create the app", "Paste the token"] && !setup.canContinue)
    await setup.load()
    #expect(setup.steps.map(\.title) == ["Create the app", "Paste the token"])
    #expect(setup.isFirstStep && setup.canContinue)
    #expect(await setup.save() == nil)

    setup.goForward()
    let last = try #require(setup.currentStep)
    #expect(setup.isLastStep && setup.fields(in: last).map(\.key) == ["token"] && !setup.canContinue)

    setup.errorMessage = "Rejected"
    #expect(!setup.isFinished(stepAt: 1) && setup.isFinished(stepAt: 0))
    setup.revisit(stepAt: 1)
    #expect(setup.stepIndex == 1 && setup.errorMessage == "Rejected")
    setup.revisit(stepAt: 0)
    #expect(setup.stepIndex == 0 && setup.errorMessage == nil)
    #expect(!setup.isFinished(stepAt: 1) && setup.canRevisit(stepAt: 1))
    setup.revisit(stepAt: 1)
    #expect(setup.stepIndex == 1)

    setup.draft.values["token"] = .string("glsa_1")
    #expect(setup.canContinue)
    #expect(await setup.save()?.id == "acc-1")
    let saved = try #require(transport.bodies(sentTo: "POST /v1/plugins/mcp-1/accounts").first)
    #expect(saved.contains(#""id":"acct-new""#) && saved.contains(#""token":"glsa_1""#))
  }

  @Test("A plugin page offers its setup guide by itself only once per plugin")
  func firstRunGuideOffer() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/guided-once/accounts", with: #"{"accounts":[]}"#)
    let spec = try JSONDecoder().decode(ServerPluginAccountSpec.self, from: Data(Self.guidedSpec.utf8))
    let server = try JSONDecoder().decode(
      ServerMcpServer.self, from: Data(Self.server(id: "guided-once", authType: "none", state: "connected").utf8))
    let accounts = PluginAccountsModel(server: server, client: Self.client(transport), spec: spec)
    #expect(accounts.takeFirstRunGuide() == nil)

    await accounts.load()

    #expect(accounts.takeFirstRunGuide()?.title == "Connect Grafana")
    #expect(accounts.takeFirstRunGuide() == nil)
    #expect(accounts.makeGuide() != nil)
  }

  @Test("A plugin whose account is entered by hand opens its account form once the connect sheet closes")
  func manualAccountFollowsConnectSheet() async throws {
    let transport = SetupTransport()
    transport.respond("GET /v1/plugins/catalog/grafana", with: Self.grafanaEntry)
    transport.respond("GET /v1/mcps", with: "[\(Self.server(authType: "none", state: "connected"))]")
    transport.respond("GET /v1/plugins/mcp-1/accounts", with: #"{"accounts":[]}"#)
    let model = PluginSetupModel(request: try Self.request(auth: "fields"), client: Self.client(transport))
    await model.refresh()
    let server = try #require(model.server)

    await model.connectSheetDismissed()
    #expect(model.addingAccount == nil)

    model.didInstall(server)
    await model.connectSheetDismissed()
    #expect(model.addingAccount?.draft.fields.map(\.key) == ["url"])
  }

  @Test("Sign-in runs on the chosen machine when it's this Mac or on Cloud, else on this Mac, else nowhere")
  func signInRoute() {
    let statuses = [
      "local": MachineStatus(isReachable: true, label: "MacBook", serverId: "server-macbook"),
      "studio": MachineStatus(isReachable: true, label: "Studio", cloudDeviceId: "device-studio"),
      "loopback-macbook": MachineStatus(isReachable: true, label: "MacBook", serverId: "server-macbook"),
      "lan-box": MachineStatus(isReachable: true, label: "Box", serverId: "server-box"),
    ]
    let client = Self.client(SetupTransport())
    func route(_ machineId: String, hasThisMac: Bool = true) -> String {
      let resolved = PluginSignInRoute.resolve(
        on: machineId, statusByMachineId: statuses, machineName: statuses[machineId]?.label, hasThisMac: hasThisMac,
        client: { _ in client })
      switch resolved {
      case let .machine(id, _): return id
      case .thisMac: return "this Mac"
      case let .unavailable(machineName): return "none: \(machineName)"
      }
    }

    #expect(route("local") == "local")
    #expect(route("loopback-macbook") == "loopback-macbook")
    #expect(route("studio") == "studio")
    #expect(route("cloud:device-offline") == "cloud:device-offline")
    #expect(route("lan-box") == "this Mac")
    #expect(route("studio", hasThisMac: false) == "studio")
    #expect(route("loopback-macbook", hasThisMac: false) == "none: MacBook")
    #expect(route("lan-box", hasThisMac: false) == "none: Box")
  }

  private static func finishConnectSheet(
    of model: PluginSetupModel,
    client: CodevisorServerClient,
    signIn: FakeWebSignIn = FakeWebSignIn(),
    title: String? = nil
  ) async throws {
    await model.performPrimaryAction()
    let target = try #require(model.connecting)
    let host = model.connectHost { _, _ in throw CancellationError() }
    let sheet = PluginConnectModel(
      entry: target.entry, installed: target.installed, client: client, host: host, webSignIn: signIn)
    if let title { #expect(sheet.primaryTitle == title) }
    #expect(await sheet.run(.finishSetup))
  }

  private static func client(_ transport: SetupTransport) -> CodevisorServerClient {
    CodevisorServerClient(config: CodevisorServerConfig(requestTransport: transport))
  }

  private static func lanClient(_ transport: SetupTransport) -> CodevisorServerClient {
    CodevisorServerClient(
      config: CodevisorServerConfig(baseURL: URL(string: "http://studio.local:4100")!, requestTransport: transport))
  }

  private static func request(auth: String) throws -> ServerPluginSetupRequest {
    let json = """
      {"plugin":"grafana","catalogId":"grafana","name":"Grafana","reason":"Watch alerts","auth":"\(auth)",\
      "capabilities":{},"machine":{"id":"m-1","name":"Studio"}}
      """
    let payload = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
    return try #require(ServerPluginSetupRequest.decoded(from: payload))
  }

  private static func server(id: String = "mcp-1", authType: String, state: String) -> String {
    """
    {"id":"\(id)","name":"Grafana","transport":"stdio","args":[],"enabled":true,"authType":"\(authType)",\
    "connectionState":"\(state)","toolCount":0,"catalogId":"grafana","createdAt":"","updatedAt":""}
    """
  }

  private static let grafanaEntry = """
    {"id":"grafana","name":"Grafana","description":"","publisher":"Codevisor","version":"1","transport":"stdio",\
    "install":{"kind":"bundled"},"capabilities":{},"accounts":{"label":"Grafana instance","fields":[\
    {"key":"url","label":"Grafana URL","type":"url","required":true}]}}
    """

  private static let remoteEntry = """
    {"id":"grafana","name":"Grafana","description":"","publisher":"Codevisor","version":"1","transport":"http",\
    "install":{"kind":"remote","url":"https://mcp.example","fields":[]},"capabilities":{}}
    """

  private static let guidedSpec = """
    {"label":"Grafana instance","fields":[{"key":"token","label":"Token","type":"secret","required":true}],\
    "guide":{"title":"Connect Grafana","summary":"Make a token.","steps":[{"title":"Create the app","detail":"d",\
    "link":{"title":"Open","url":"https://g.example/new","query":{"manifest_json":{"url":"{{ingress.hooks}}"}}}},\
    {"title":"Paste the token","detail":"d","fields":["token"]}]}}
    """

  private static let guidedEntry = """
    {"id":"grafana","name":"Grafana","description":"","publisher":"Codevisor","version":"1","transport":"stdio",\
    "install":{"kind":"bundled"},"capabilities":{},"accounts":\(guidedSpec)}
    """

  private static let resolvedGuide = """
    {"accountId":"acct-new","title":"Connect Grafana","summary":"Make a token.","steps":[\
    {"title":"Create the app","detail":"d","link":{"title":"Open","url":"https://g.example/new?x=1"},"fields":[]},\
    {"title":"Paste the token","detail":"d","fields":["token"]}]}
    """

  private static let account = """
    {"id":"acc-1","plugin":"grafana","method":"fields","values":{},"secretsSet":[],"status":"ok","createdAt":""}
    """
}

private struct CompletionBody: Decodable {
  var callbackUrl: String
}

private final class SetupTransport: ServerRequestTransport, Sendable {
  private let routes = Mutex<[String: (status: Int, body: String)]>([:])
  private let sent = Mutex<[String: [String]]>([:])
  private let sentQueries = Mutex<[String: [String]]>([:])
  private let signals = Mutex<[String: TestSignal]>([:])
  private let drops = Mutex<Set<String>>([])

  func requested(_ route: String) -> TestSignal {
    signals.withLock { signals in
      if let signal = signals[route] { return signal }
      let signal = TestSignal()
      signals[route] = signal
      return signal
    }
  }

  func bodies(sentTo route: String) -> [String] {
    sent.withLock { $0[route] ?? [] }
  }

  func queries(sentTo route: String) -> [String] {
    sentQueries.withLock { $0[route] ?? [] }
  }

  func respond(_ route: String, with body: String, status: Int = 200) {
    routes.withLock { $0[route] = (status, body) }
  }

  func dropConnection(on route: String) {
    _ = drops.withLock { $0.insert(route) }
  }

  func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let url = try #require(request.url)
    let route = "\(request.httpMethod ?? "GET") \(url.path)"
    let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
    sent.withLock { $0[route, default: []].append(body) }
    sentQueries.withLock { $0[route, default: []].append(url.query() ?? "") }
    requested(route).signal()
    if drops.withLock({ $0.remove(route) }) != nil { throw URLError(.networkConnectionLost) }
    let reply = try #require(routes.withLock { $0[route] }, "Unexpected request \(route)")
    let response = try #require(
      HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: nil))
    return (Data(reply.body.utf8), response)
  }
}
