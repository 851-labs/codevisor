import Foundation
import ACPKit
import os

extension SessionController {
  public var isPrepared: Bool { preparationState == .ready }

  public func prepare() async {
    guard isServerReady else { return }
    guard let serverClient else {
      preparationState = .failed
      return
    }
    let target = CapabilityFetchTarget(
      serverId: project.serverId,
      cwd: capabilityCwd
    )
    if seedFromCachedServerCapabilities() {
      preparationState = .ready
      await resolveAutomaticSelectionIfNeeded()
      await resolveDraftModelAvailabilityIfNeeded()
      await resolveDraftModelSettingsIfNeeded()
      Task { await self.loadChosenHarness(serverClient, target: target) }
      return
    }
    preparationState =
      configCache.signInRequired(forServer: project.serverId).isEmpty ? .loading : .ready
    let requestRevision = beginHarnessCapabilityRefresh()
    _ = await prepareFromServerCapabilities(
      serverClient,
      target: target,
      requestRevision: requestRevision
    )
    await resolveAutomaticSelectionIfNeeded()
    await resolveDraftModelAvailabilityIfNeeded()
    await resolveDraftModelSettingsIfNeeded()
  }

  private func loadChosenHarness(
    _ serverClient: any CodevisorServerClienting, target: CapabilityFetchTarget
  ) async {
    guard let harnessId = selectedHarnessId else { return }
    let response = try? await serverClient.capabilities(
      cwd: target.cwd, harnessId: harnessId, configSelections: [:], sessionId: nil, check: .known)
    guard let capability = response?.harnesses.first(where: { $0.harness.id == harnessId }),
      capability.inspectionFailed != true, !capability.configOptions.isEmpty,
      project.serverId == target.serverId, capabilityCwd == target.cwd, selectedHarnessId == harnessId
    else { return }
    configCache.store(capability, forServer: target.serverId)
    configCache.storeSkills(from: [capability], forServer: target.serverId, cwd: target.cwd)
    applyHarnessCapabilities(configCache.capabilities(forServer: target.serverId))
    await resolveAutomaticSelectionIfNeeded()
    await resolveDraftModelAvailabilityIfNeeded()
    await resolveDraftModelSettingsIfNeeded()
  }

  public func prepareExistingSessionCapabilities() async {
    await loadExistingSessionCapabilities(check: .known)
  }

  private func loadExistingSessionCapabilities(check: CapabilityCheck) async {
    let harnessId = serverSession?.harnessId ?? selectedHarnessId ?? ""
    guard hasExistingAgentSession, let serverClient, !harnessId.isEmpty else { return }
    let startedAt = ProcessInfo.processInfo.systemUptime
    let target = CapabilityFetchTarget(serverId: project.serverId, cwd: sessionCwdURL.path)
    let savedSelections = existingChatSelections
    do {
      let response = try await serverClient.capabilities(
        cwd: target.cwd,
        harnessId: harnessId,
        configSelections: savedSelections,
        sessionId: serverSession?.id,
        check: check
      )
      guard let capability = response.harnesses.first(where: { $0.harness.id == harnessId }) else {
        existingConfigurationError = "The chat's harness is unavailable."
        updateConfigurationValidationState()
        logExistingChatPhase("capabilities_missing", harnessId: harnessId, startedAt: startedAt)
        return
      }
      let isMachineWideCatalog = savedSelections.isEmpty
      if isMachineWideCatalog, capability.inspectionFailed != true, !capability.configOptions.isEmpty {
        configCache.store(capability, forServer: project.serverId)
      }
      configCache.storeSkills(from: [capability], forServer: target.serverId, cwd: target.cwd)
      applyHarnessCapabilities([capability])
      if !configCache.hasCatalog(forServer: target.serverId) {
        Task { await revalidateMachineModelsIfStale(serverClient) }
      }
      didLoadExistingHarnessCapabilities = true
      existingConfigurationError = nil
      updateConfigurationValidationState()
      logExistingChatPhase("capabilities_ready", harnessId: harnessId, startedAt: startedAt)
    } catch  where isTaskCancellation(error) {
      return
    } catch  where ServerConnectionLoss.isConnectionLoss(error) {
      logExistingChatPhase("capabilities_waiting", harnessId: harnessId, startedAt: startedAt)
      await waitUntilServerReady()
      try? await Task.sleep(for: Self.capabilitiesRetryDelay)
      guard !Task.isCancelled else { return }
      await loadExistingSessionCapabilities(check: check)
    } catch {
      existingConfigurationError = serverErrorMessage(error)
      updateConfigurationValidationState()
      logExistingChatPhase("capabilities_failed", harnessId: harnessId, startedAt: startedAt)
    }
  }

  private static let capabilitiesRetryDelay: Duration = .milliseconds(500)

  public func retryExistingSessionCapabilities() async {
    didLoadExistingHarnessCapabilities = false
    existingConfigurationError = nil
    updateConfigurationValidationState()
    await loadExistingSessionCapabilities(check: .recent)
  }

  public func refreshHarnessCapabilities() async {
    guard let serverClient else {
      preparationState = .failed
      isRefreshingHarnessCapabilities = false
      return
    }
    let requestRevision = beginHarnessCapabilityRefresh()
    _ = await prepareFromServerCapabilities(
      serverClient,
      target: CapabilityFetchTarget(
        serverId: project.serverId,
        cwd: capabilityCwd
      ),
      requestRevision: requestRevision,
      force: true
    )
    await resolveAutomaticSelectionIfNeeded()
    await resolveDraftModelAvailabilityIfNeeded()
    await resolveDraftModelSettingsIfNeeded()
  }

  public func revalidateHarnessCapabilitiesIfStale() async {
    guard let serverClient else { return }
    guard acceptsNewChatDefaults else {
      await revalidateMachineModelsIfStale(serverClient)
      return
    }
    let target = CapabilityFetchTarget(serverId: project.serverId, cwd: capabilityCwd)
    guard configCache.needsCapabilityRevalidation(forServer: target.serverId, cwd: target.cwd)
    else { return }
    let requestRevision = beginHarnessCapabilityRefresh()
    _ = await prepareFromServerCapabilities(
      serverClient,
      target: target,
      requestRevision: requestRevision
    )
    await resolveAutomaticSelectionIfNeeded()
    await resolveDraftModelAvailabilityIfNeeded()
    await resolveDraftModelSettingsIfNeeded()
  }

  private func revalidateMachineModelsIfStale(_ serverClient: any CodevisorServerClienting) async {
    let serverId = project.serverId
    guard configCache.needsCapabilityRevalidation(forServer: serverId) else { return }
    do {
      _ = try await configCache.revalidateMachineCapabilities(forServer: serverId, client: serverClient)
    } catch {
      Log.session.error("model list refresh failed: \(String(describing: error), privacy: .public)")
    }
  }

  public func invalidateHarnessCapabilities() {
    harnessCapabilityRequestRevision &+= 1
    guard model == nil else { return }
    cancelModelConfigurationResolution()
    isRefreshingHarnessCapabilities = true
    preparationState =
      harnesses.isEmpty && configCache.signInRequired(forServer: project.serverId).isEmpty
      ? .loading : .ready
  }

  var hasSettledCatalogKnowledge: Bool {
    if harnesses.isEmpty {
      return !configCache.signInRequired(forServer: project.serverId).isEmpty
    }
    return harnesses.contains { !(configOptionsByHarness[$0.id] ?? []).isEmpty }
  }

  func finishInitialHistoryLoading(sessionId: UUID, outcome: String) {
    guard isLoadingInitialHistory else { return }
    let startedAt = initialHistoryLoadStartedAt ?? ProcessInfo.processInfo.systemUptime
    isLoadingInitialHistory = false
    initialHistoryLoadStartedAt = nil
    let durationMs = Int(((ProcessInfo.processInfo.systemUptime - startedAt) * 1_000).rounded())
    Log.session.info(
      "existing_chat_history phase=\(outcome, privacy: .public) session_id=\(sessionId.uuidString, privacy: .public) duration_ms=\(durationMs)"
    )
  }

  func logExistingChatPhase(
    _ phase: String,
    harnessId: String,
    startedAt: TimeInterval
  ) {
    let durationMs = Int(((ProcessInfo.processInfo.systemUptime - startedAt) * 1_000).rounded())
    Log.session.info(
      "existing_chat_load phase=\(phase, privacy: .public) harness_id=\(harnessId, privacy: .public) duration_ms=\(durationMs)"
    )
  }

  private func beginHarnessCapabilityRefresh() -> UInt64 {
    harnessCapabilityRequestRevision &+= 1
    isRefreshingHarnessCapabilities = true
    return harnessCapabilityRequestRevision
  }

  struct CapabilityFetchTarget {
    let serverId: String
    let cwd: String
  }

  var capabilityCwd: String {
    project.lacksFolder ? "" : project.folderURL.path
  }

  @discardableResult
  private func prepareFromServerCapabilities(
    _ serverClient: any CodevisorServerClienting,
    target: CapabilityFetchTarget,
    requestRevision: UInt64,
    force: Bool = false
  ) async -> Bool {
    do {
      guard
        let capabilities = try await configCache.revalidateCapabilities(
          forServer: target.serverId,
          cwd: target.cwd,
          client: serverClient,
          force: force
        )
      else {
        return false
      }
      guard requestRevision == harnessCapabilityRequestRevision else { return false }
      guard project.serverId == target.serverId else { return false }
      applyHarnessCapabilities(capabilities)
      preparationState = .ready
      isRefreshingHarnessCapabilities = false
      return true
    } catch {
      guard requestRevision == harnessCapabilityRequestRevision else { return false }
      Log.session.error("capability fetch failed: \(String(describing: error), privacy: .public)")
      if harnesses.isEmpty {
        preparationState = .failed
      }
      isRefreshingHarnessCapabilities = false
      return false
    }
  }

  @discardableResult
  func seedFromCachedServerCapabilities() -> Bool {
    guard serverClient != nil else { return false }
    let cached = configCache.capabilities(forServer: project.serverId).filter { capability in
      capability.harness.enabled && capability.harness.isReady
    }
    guard !cached.isEmpty else { return false }
    applyHarnessCapabilities(cached)
    return true
  }

  func adoptHarnessCapability(_ capability: ServerHarnessCapability) {
    applyHarnessCapabilities([capability])
    preparationState = .ready
  }

  private func applyHarnessCapabilities(_ capabilities: [ServerHarnessCapability]) {
    let available = capabilities.map(\.harness)
    harnesses = available
    for capability in capabilities {
      let isConnectedHarness =
        model != nil
        && connectedHarnessId == capability.harness.id
      if !isConnectedHarness {
        if configOptionsByHarness[capability.harness.id] != capability.configOptions {
          forgetDraftModelSettings(forHarness: capability.harness.id)
        }
        configOptionsByHarness[capability.harness.id] = capability.configOptions
      }
      if let modes = capability.modes {
        modeStateByHarness[capability.harness.id] = modes
      }
      supportsGoalsByHarness[capability.harness.id] = capability.supportsGoals ?? false
      if let supportsSteering = capability.supportsSteering {
        supportsSteeringByHarness[capability.harness.id] = supportsSteering
      }
    }
    if acceptsNewChatDefaults {
      applyNewChatSelectionPolicy(capabilities)
    } else if selectedHarnessId == nil {
      selectedHarnessId = harnesses.first?.id
    }
  }

  private func forgetDraftModelSettings(forHarness harnessId: String) {
    let prefix = Self.draftModelSettingsKey(harnessId: harnessId, model: "")
    draftModelSettings = draftModelSettings.filter { !$0.key.hasPrefix(prefix) }
  }
}
