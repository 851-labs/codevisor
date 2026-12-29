import Foundation
import ACPKit

extension SessionController {
  @discardableResult
  public func reconcileExistingSession(_ session: ChatSession) -> Bool {
    guard serverSession.map(ExistingSessionRuntimeState.init) != ExistingSessionRuntimeState(session)
    else { return false }
    configureExistingSession(session)
    return true
  }

  public func configureExistingSession(_ session: ChatSession) {
    let identityChanged =
      serverSession?.id != session.id
      || resumeAgentSessionId != session.agentSessionId
    let wasDraft = acceptsNewChatDefaults
    serverSession = session
    resumeAgentSessionId = session.agentSessionId
    if session.agentSessionId?.isEmpty == false {
      draftModelAvailability = nil
    }
    if wasDraft, !acceptsNewChatDefaults {
      pendingConfiguration.restoreValues([:])
      clearAutomaticSelection()
    }
    if !session.harnessId.isEmpty {
      selectedHarnessId = session.harnessId
    }
    guard model == nil else { return }
    guard identityChanged, session.agentSessionId?.isEmpty == false, !isConnecting else { return }
    didLoadExistingHarnessCapabilities = false
    didFinishExistingRuntimeConfiguration = false
    didLoadExistingRuntimeConfiguration = false
    existingConfigurationError = nil
    configurationAdjustmentMessage = nil
    configurationValidationState = .connecting
    isLoadingInitialHistory = true
    initialHistoryLoadStartedAt = ProcessInfo.processInfo.systemUptime
    showCachedTranscript()
  }

  var hasExistingAgentSession: Bool {
    resumeAgentSessionId?.isEmpty == false
      || serverSession?.agentSessionId?.isEmpty == false
  }

  public var isConnectingToHarness: Bool {
    configurationValidationState == .connecting
  }

  public var configurationValidationError: String? {
    guard transcriptSandboxPower == nil, case let .failed(message) = configurationValidationState else { return nil }
    return message
  }

  public var failureBannerMessage: String? {
    guard case let .failed(message) = status, message != configurationValidationError else { return nil }
    return message
  }

  func updateConfigurationValidationState() {
    guard hasExistingAgentSession else {
      configurationValidationState = .ready
      return
    }
    if didLoadExistingRuntimeConfiguration
      || (didFinishExistingRuntimeConfiguration && didLoadExistingHarnessCapabilities)
    {
      configurationValidationState = .ready
    } else if didFinishExistingRuntimeConfiguration,
      let existingConfigurationError
    {
      configurationValidationState = .failed(existingConfigurationError)
    } else {
      configurationValidationState = .connecting
    }
  }

  public var configOptions: [SessionConfigOption] {
    acceptsNewChatDefaults ? draftConfigOptions : existingChatConfigOptions
  }

  func draftCatalogOptions(for harnessId: String) -> [SessionConfigOption] {
    let cached = configCache.options(forHarness: harnessId, onServer: project.serverId)
    if !cached.isEmpty { return cached }
    return configOptionsByHarness[harnessId] ?? []
  }

  private var draftConfigOptions: [SessionConfigOption] {
    guard let harnessId = activeHarnessId else { return [] }
    let pendingConfig = pendingConfiguration.values(for: harnessId) ?? [:]
    var options = draftCatalogOptions(for: harnessId)
    if let catalogModel = Self.modelOption(in: options),
      let staged = pendingConfig[catalogModel.id], !staged.isEmpty,
      let resolved = draftModelSettings[
        Self.draftModelSettingsKey(harnessId: harnessId, model: staged)]
    {
      options = resolved.map { $0.id == catalogModel.id ? catalogModel : $0 }
    }
    if let index = options.firstIndex(where: Self.isModelOption),
      pendingConfig[options[index].id]?.isEmpty != false
    {
      options[index].currentValue = ""
    }
    return applying(pendingConfig, to: options)
  }

  private var existingChatConfigOptions: [SessionConfigOption] {
    guard let harnessId = activeHarnessId else { return [] }
    let pending = pendingConfiguration.values(for: harnessId) ?? [:]
    var options = offeringMachineModels(in: existingChatReportedOptions, harnessId: harnessId)
    if unavailableExistingModelValue != nil,
      let index = options.firstIndex(where: Self.isModelOption)
    {
      options[index].currentValue = ""
    }
    return applying(pending, to: options)
  }

  var existingChatReportedOptions: [SessionConfigOption] {
    guard let harnessId = activeHarnessId else { return [] }
    if let model, !model.configOptions.isEmpty { return model.configOptions }
    let definitions =
      configOptionsByHarness[harnessId].flatMap { $0.isEmpty ? nil : $0 }
      ?? configCache.options(forHarness: harnessId, onServer: project.serverId)
    return SavedSessionConfigOptions.project(definitions: definitions, selections: existingChatSelections)
  }

  private func offeringMachineModels(
    in options: [SessionConfigOption],
    harnessId: String
  ) -> [SessionConfigOption] {
    let catalog = configCache.options(forHarness: harnessId, onServer: project.serverId)
    guard let machineModels = Self.modelOption(in: catalog) else { return options }
    return options.map { option in
      guard Self.isModelOption(option) else { return option }
      var offered = option
      offered.options = machineModels.options
      return offered
    }
  }

  var existingChatSelections: [String: String] {
    var values = firstSendSelections
    values.merge(serverSession?.configSelections ?? [:]) { _, saved in saved }
    return values.filter { !$0.value.isEmpty }
  }

  private func applying(
    _ pending: [String: String],
    to options: [SessionConfigOption]
  ) -> [SessionConfigOption] {
    guard !pending.isEmpty else { return options }
    return options.map { option in
      guard let value = pending[option.id] else { return option }
      var updated = option
      updated.currentValue = value
      if !value.isEmpty, Self.isModelOption(option),
        !option.options.contains(where: { $0.value == value }),
        let name = stagedModelNames[value]
      {
        updated.options.append(SessionConfigSelectOption(value: value, name: name))
      }
      return updated
    }
  }

  static func isModelOption(_ option: SessionConfigOption) -> Bool {
    SavedSessionConfigOptions.isModelOption(option)
  }

  func modelConfigId(forHarness harnessId: String) -> String {
    let sources: [[SessionConfigOption]] = [
      model?.configOptions ?? [],
      configOptionsByHarness[harnessId] ?? [],
      configCache.options(forHarness: harnessId, onServer: project.serverId),
    ]
    for options in sources {
      if let option = options.first(where: {
        $0.category == SessionConfigOption.Category.model
      }) {
        return option.id
      }
    }
    return "model"
  }

  private static let modelMenuCategories: Set<String> = [
    SessionConfigOption.Category.model,
    SessionConfigOption.Category.thoughtLevel,
    SessionConfigOption.Category.speed,
  ]

  static let modelSettingCategories: Set<String> = [
    SessionConfigOption.Category.thoughtLevel,
    SessionConfigOption.Category.speed,
    SessionConfigOption.Category.modelConfig,
  ]

  static let rememberedConfigCategories = modelSettingCategories.union([SessionConfigOption.Category.model])

  static func isModelSetting(_ option: SessionConfigOption) -> Bool {
    modelSettingCategories.contains(option.category ?? "") && !isModelOption(option)
  }

  public var modelOption: SessionConfigOption? {
    configOptions.first { $0.category == SessionConfigOption.Category.model && !$0.options.isEmpty }
  }

  public var thoughtLevelOptions: [SessionConfigOption] {
    configOptions.filter { $0.category == SessionConfigOption.Category.thoughtLevel && !$0.options.isEmpty }
  }

  public var speedOption: SessionConfigOption? {
    configOptions.first { $0.category == SessionConfigOption.Category.speed && !$0.options.isEmpty }
  }

  public var hasModelMenu: Bool {
    modelOption != nil || !thoughtLevelOptions.isEmpty || speedOption != nil
  }

  public var isLoadingModelMenu: Bool {
    if acceptsNewChatDefaults, !isServerReady, sandboxRunsInCloud { return false }
    if !acceptsNewChatDefaults {
      return isAwaitingExistingChatModel
    }
    guard !hasModelMenu else { return false }
    if isRefreshingHarnessCapabilities { return !hasSettledCatalogKnowledge }
    if isConnecting || isConnectingToHarness { return true }
    return model == nil && preparationState == .loading
  }

  private var isAwaitingExistingChatModel: Bool {
    if unavailableExistingModelValue != nil { return false }
    if let option = modelOption, !option.currentValue.isEmpty { return false }
    if case .failed = status { return false }
    if case .failed = configurationValidationState { return false }
    if isConnectingToHarness { return true }
    return model == nil && (hasExistingAgentSession || hasSentFirst || isConnecting)
  }

  public var pickerOptions: [SessionConfigOption] {
    let order = [SessionConfigOption.Category.modelConfig]
    return
      configOptions
      .filter { option in
        !option.options.isEmpty
          && !Self.modelMenuCategories.contains(option.category ?? "")
          && option.category != SessionConfigOption.Category.mode
          && option.id != "mode"
      }
      .sorted { left, right in
        let leftIndex = order.firstIndex(of: left.category ?? "") ?? 99
        let rightIndex = order.firstIndex(of: right.category ?? "") ?? 99
        if leftIndex == rightIndex { return left.name < right.name }
        return leftIndex < rightIndex
      }
  }

  @discardableResult
  public func setConfigOption(_ configId: String, _ value: String) async -> Bool {
    clearAutomaticSelection()
    let optionBeforeChange = configOptions.first { $0.id == configId }
    let previousValue = optionBeforeChange?.currentValue
    let isModelChange =
      optionBeforeChange.map(Self.isModelOption) ?? (configId == "model")
    let wasDraft = acceptsNewChatDefaults
    let harnessId = activeHarnessId
    if value == "persistent", optionBeforeChange?.category == SessionConfigOption.Category.thoughtLevel,
      let previousValue, previousValue != value, let harnessId, let modelValue = modelOption?.currentValue
    {
      effortBeforePersistent[Self.draftModelSettingsKey(harnessId: harnessId, model: modelValue)] = previousValue
    }
    var accepted = true
    if let model, !isConnectingToHarness, let harnessId {
      pendingConfiguration.stage(value, for: configId, in: harnessId)
      accepted = await model.configuration.set(configId: configId, value: value)
      pendingConfiguration.clearAppliedValue(value, for: configId, in: harnessId)
      if let connectedHarnessId, !model.configOptions.isEmpty {
        configOptionsByHarness[connectedHarnessId] = model.configOptions
      }
    } else if let harnessId = wasDraft ? selectedHarnessId : harnessId {
      pendingConfiguration.stage(value, for: configId, in: harnessId)
    }
    if accepted, isModelChange {
      if previousValue != value {
        captureModelSelected(modelId: value, previousModelId: previousValue)
      }
      configurationAdjustmentMessage = nil
      draftModelAvailability = nil
      acknowledgedUnavailableModelValue =
        serverSession?.unavailableConfigSelections?[configId] ?? acknowledgedUnavailableModelValue
      model?.clearModelFallback()
    }
    if accepted, wasDraft, acceptsNewChatDefaults,
      Self.rememberedConfigCategories.contains(optionBeforeChange?.category ?? "")
        || isModelChange,
      let harnessId = selectedHarnessId
    {
      rememberConfigPick(configId, value, isModelChange: isModelChange, harnessId: harnessId)
      composerDefaults?.rememberHarnessSelection(
        in: resolvedComposerDefaultsScope,
        harnessId: harnessId
      )
    }
    return accepted
  }

  private func rememberConfigPick(_ configId: String, _ value: String, isModelChange: Bool, harnessId: String) {
    var configValues = [configId: value]
    var modelOptionId: String? = configId
    if !isModelChange {
      configValues = rememberedConfigValues.merging(configValues) { _, picked in picked }
      modelOptionId = configOptions.first(where: Self.isModelOption)?.id
    }
    composerDefaults?.rememberConfigSelections(
      harnessId: harnessId,
      modelOptionId: modelOptionId,
      configValues: configValues
    )
  }

  public func dismissConfigurationAdjustment() {
    configurationAdjustmentMessage = nil
  }

  func resolveAutomaticSelectionIfNeeded() async {
    guard automaticSelectionNeedsResolution, let intent = automaticSelectionIntent else {
      return
    }
    await resolveRetargetedComposerSelection(intent, targetServerId: project.serverId)
  }
}

private struct ExistingSessionRuntimeState: Equatable {
  let id: UUID
  let projectId: UUID
  let serverId: String
  let harnessId: String
  let harnessAccountId: String?
  let agentSessionId: String?
  let worktreeName: String?
  let cwd: String?
  let configSelections: [String: String]?
  let unavailableConfigSelections: [String: String]?

  init(_ session: ChatSession) {
    id = session.id
    projectId = session.projectId
    serverId = session.serverId
    harnessId = session.harnessId
    harnessAccountId = session.harnessAccountId
    agentSessionId = session.agentSessionId
    worktreeName = session.worktreeName
    cwd = session.cwd
    configSelections = session.configSelections
    unavailableConfigSelections = session.unavailableConfigSelections
  }
}
