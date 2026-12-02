import CodevisorCore
import Foundation
import Observation

@MainActor
@Observable
public final class PluginAccountGuideModel: Identifiable {
  public private(set) var guide: ServerPluginAccountGuide?
  public private(set) var loadError: String?
  public private(set) var needsCloudSignIn = false
  public private(set) var cloudSignInStep: ServerPluginAccountGuide.Step?
  public private(set) var isSaving = false
  public private(set) var stepIndex = 0
  public private(set) var furthestStepIndex = 0
  public var errorMessage: String? {
    didSet { if errorMessage == nil { rejectedFieldKey = nil } }
  }
  public private(set) var rejectedFieldKey: String?
  public var draft: ConfigFieldDraft

  @ObservationIgnored public let spec: ServerPluginAccountSpec
  @ObservationIgnored let catalogId: String?
  @ObservationIgnored let client: any CodevisorServerClienting
  @ObservationIgnored private let serverId: String
  @ObservationIgnored private let accountId: String
  @ObservationIgnored private let startingValues: [String: ServerConfigFieldValue]

  public init(
    spec: ServerPluginAccountSpec,
    serverId: String,
    catalogId: String? = nil,
    client: any CodevisorServerClienting,
    accountId: String = UUID().uuidString.lowercased()
  ) {
    self.spec = spec
    self.serverId = serverId
    self.catalogId = catalogId
    self.client = client
    self.accountId = accountId
    let draft = ConfigFieldDraft(fields: spec.fields)
    self.draft = draft
    startingValues = draft.values
  }

  public var title: String { guide?.title ?? spec.guide?.title ?? spec.label }

  public var steps: [ServerPluginAccountGuide.Step] {
    (cloudSignInStep.map { [$0] } ?? []) + (guide?.steps ?? spec.guide?.steps ?? [])
  }

  public var isOnCloudSignInStep: Bool { cloudSignInStep != nil && stepIndex == 0 }

  public var currentStep: ServerPluginAccountGuide.Step? {
    steps.indices.contains(stepIndex) ? steps[stepIndex] : nil
  }

  public var firstStepIndex: Int { cloudSignInStep != nil && !needsCloudSignIn ? 1 : 0 }

  public var isFirstStep: Bool { stepIndex == firstStepIndex }

  public var isLastStep: Bool { stepIndex == steps.count - 1 }

  public var primaryAction: PluginAccountGuidePrimaryAction {
    if isOnCloudSignInStep { return .signInToCloud }
    if let link = currentStep?.link, let url = url(of: link) { return .openLink(title: link.title, url: url) }
    return isLastStep ? .connect : .next
  }

  public var hasProgress: Bool { furthestStepIndex > firstStepIndex || draft.values != startingValues }

  public var canContinue: Bool {
    guard let currentStep, !isSaving, !isOnCloudSignInStep else { return false }
    if currentStep.link != nil { return guide != nil }
    if isLastStep { return draft.isComplete }
    return fields(in: currentStep).allSatisfy(isFilled)
  }

  public func load() async {
    guard guide == nil else { return }

    do {
      guide = try await client.pluginAccountGuide(serverId: serverId, accountId: accountId)
      loadError = nil
      needsCloudSignIn = false
      if isOnCloudSignInStep { goPastCloudSignIn() }
    } catch {
      showCloudSignIn(ServerPluginAccountRefusal.cloudSignInStep(in: error), or: error)
    }
  }

  public func continueSetup(opening open: (URL) -> Void) async -> ServerPluginAccount? {
    guard canContinue else { return nil }

    switch primaryAction {
    case .signInToCloud:
      return nil
    case let .openLink(_, url):
      open(url)
      goForward()
      return nil
    case .next:
      goForward()
      return nil
    case .connect:
      return await save()
    }
  }

  public func value(for key: String) -> ServerConfigFieldValue? { draft.values[key] }

  public func url(of link: ServerPluginAccountGuide.Link) -> URL? {
    let filled = draft.fields.reduce(link.url) { url, field in
      let text = draft.values[field.key]?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let encoded = text.addingPercentEncoding(withAllowedCharacters: Self.queryValueCharacters) ?? ""
      return url.replacingOccurrences(of: "{{fields.\(field.key)}}", with: encoded)
    }
    return URL(string: filled)
  }

  private static let queryValueCharacters = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))

  public func clearSecretValues() { draft.clearSecretValues() }

  public func setValue(_ value: ServerConfigFieldValue?, for key: String) {
    guard draft.values[key] != value else { return }
    draft.values[key] = value
    errorMessage = nil
  }

  public func fields(in step: ServerPluginAccountGuide.Step) -> [ServerConfigField] {
    step.fields.compactMap { key in draft.fields.first { $0.key == key } }
  }

  public func goForward() {
    guard canContinue, !isLastStep else { return }
    errorMessage = nil
    stepIndex += 1
    furthestStepIndex = max(furthestStepIndex, stepIndex)
  }

  public func goBack() {
    guard stepIndex > firstStepIndex else { return }
    errorMessage = nil
    stepIndex -= 1
  }

  public func revisit(stepAt index: Int) {
    guard canRevisit(stepAt: index), !isSaving else { return }
    errorMessage = nil
    stepIndex = index
  }

  public func isFinished(stepAt index: Int) -> Bool { index < furthestStepIndex && index != stepIndex }

  public func canRevisit(stepAt index: Int) -> Bool {
    index >= firstStepIndex && index <= furthestStepIndex && index != stepIndex
  }

  public var canConnect: Bool { guide != nil && !isSaving && !needsCloudSignIn && draft.isComplete }

  public func save() async -> ServerPluginAccount? {
    guard isLastStep, canContinue else { return nil }
    return await connect()
  }

  public func connect() async -> ServerPluginAccount? {
    guard let guide, canConnect else { return nil }

    isSaving = true
    defer { isSaving = false }
    do {
      let saved = try await client.savePluginAccount(serverId: serverId, accountId: nil, draft: accountDraft(guide))
      errorMessage = nil
      return saved
    } catch {
      let fieldKey = ServerPluginAccountRefusal.fieldKey(in: error)
      returnToStep(refusing: fieldKey)
      errorMessage = ErrorReporter.userFacingMessage(for: error)
      rejectedFieldKey = fieldKey
      return nil
    }
  }

  private func showCloudSignIn(_ step: ServerPluginAccountGuide.Step?, or error: any Error) {
    guard let step else {
      loadError = ErrorReporter.userFacingMessage(for: error)
      needsCloudSignIn = false
      return
    }
    cloudSignInStep = cloudSignInStep ?? step
    needsCloudSignIn = true
    loadError = nil
  }

  private func goPastCloudSignIn() {
    stepIndex = 1
    furthestStepIndex = max(furthestStepIndex, stepIndex)
  }

  private func returnToStep(refusing fieldKey: String?) {
    guard let fieldKey, let index = steps.firstIndex(where: { $0.fields.contains(fieldKey) }) else { return }
    stepIndex = index
  }

  private func accountDraft(_ guide: ServerPluginAccountGuide) -> ServerPluginAccountDraft {
    ServerPluginAccountDraft(id: guide.accountId, values: draft.submittedValues)
  }

  private func isFilled(_ field: ServerConfigField) -> Bool {
    guard let text = draft.values[field.key]?.text else { return false }
    return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
}
