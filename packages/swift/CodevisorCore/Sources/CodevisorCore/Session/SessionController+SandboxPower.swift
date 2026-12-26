import Foundation

extension SessionController {
  static let sandboxWakeFailure = "The sandbox didn’t wake up. Try again in a moment."

  private var machinePower: SandboxMachinePower? {
    machines?.sandboxPower(forMachineId: project.serverId)
  }

  public var sandboxPower: SandboxPower? { machinePower?.power }

  var transcriptSandboxPower: TranscriptSandboxPower? {
    switch sandboxPower {
    case .paused?:
      isReconnectingAfterWake ? .waking : .paused(wakeFailure: machinePower?.wakeFailure ?? sandboxWakeFailure)
    case .waking?: .waking
    case nil: isReconnectingAfterWake ? .waking : nil
    }
  }

  public var isAwaitingInitialHistory: Bool {
    (isLoadingInitialHistory || isAwaitingBotConversation) && transcriptSandboxPower == nil
  }

  private var isAwaitingBotConversation: Bool {
    guard presentsBotConversation, let model else { return false }
    return model.isLoadingBotConversation && model.botLog.isEmpty
  }

  public func wakeSandbox() async {
    guard !isReconnectingAfterWake else { return }
    sandboxWakeFailure = nil
    isReconnectingAfterWake = true
    await reconnectSandbox()
  }

  private func reconnectSandbox() async {
    defer { isReconnectingAfterWake = false }
    do {
      try await machines?.wakeSandbox(forMachineId: project.serverId)
    } catch {
      sandboxWakeFailure = "Couldn’t wake it. \(error.localizedDescription)"
      return
    }
    let timeout = Task { [weak self] in
      try await Task.sleep(for: .seconds(180))
      self?.sandboxWakeFailure = Self.sandboxWakeFailure
    }
    let refresh = Task { [weak self] in
      while self?.sandboxPower == .waking {
        try await Task.sleep(for: .seconds(2))
        guard let self else { return }
        await machines?.refreshSandboxWake(forMachineId: project.serverId)
      }
    }
    defer {
      timeout.cancel()
      refresh.cancel()
    }
    await reconnectOnceAwake()
  }

  private func reconnectOnceAwake() async {
    for delay in Self.wakeReconnectDelays {
      guard await ObservedState.first({ self.wakeOutcome }) == true else {
        sandboxWakeFailure = machinePower?.wakeFailure ?? Self.sandboxWakeFailure
        return
      }
      guard (try? await Task.sleep(for: delay)) != nil else { return }

      await retrySessionFailure()
      if configurationValidationState == .ready { return }
    }
  }

  private static let wakeReconnectDelays: [Duration] = [
    .zero, .seconds(2), .seconds(5), .seconds(10), .seconds(15), .seconds(30), .seconds(30), .seconds(60),
  ]

  private var wakeOutcome: Bool? {
    if sandboxPower == .paused || sandboxWakeFailure != nil { return false }
    return sandboxPower == nil && isServerReady ? true : nil
  }

  func wakeSandboxForSend() {
    guard !isReconnectingAfterWake, let machines, machines.isSandbox(project.serverId) else { return }
    sandboxWakeFailure = nil
    if sandboxPower == nil, isServerReady {
      Task { await machines.keepSandboxAwake(forMachineId: project.serverId) }
      return
    }
    isReconnectingAfterWake = true
    Task {
      if sandboxPower == nil { await machines.loadSandboxMachineProfiles() }
      if sandboxPower != nil {
        await reconnectSandbox()
      } else {
        isReconnectingAfterWake = false
        await machines.keepSandboxAwake(forMachineId: project.serverId)
      }
    }
  }
}
