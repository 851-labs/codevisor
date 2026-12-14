import ActivityKit
import CodevisorCallActivity
import CodevisorCore
import CodevisorUI
import Foundation
import Observation

final class VoiceCallLiveActivity {
  static let shared = VoiceCallLiveActivity()

  private var environment: AppEnvironment?
  private static let pictureByteLimit = 2_600

  private var activityId: String?
  private var isStarting = false
  private var shownCall: VoiceCall?
  private var observation: UInt64 = 0

  func attach(to environment: AppEnvironment) {
    self.environment = environment
    VoiceCallActivityActions.end = { environment.voiceCalls.end() }
    VoiceCallActivityActions.toggleMute = { environment.voiceCalls.toggleMute() }
    endLeftovers()
    follow()
  }

  private func follow() {
    guard let environment else { return }

    observation &+= 1
    let call = withObservationTracking {
      environment.voiceCalls.call
    } onChange: { [weak self, observation] in
      Task { @MainActor in self?.observedChange(during: observation) }
    }
    show(call)
  }

  private func observedChange(during observed: UInt64) {
    guard observed == observation else { return }
    follow()
  }

  private func show(_ call: VoiceCall?) {
    guard call != shownCall else { return }

    if call?.botSessionId != shownCall?.botSessionId { end() }
    shownCall = call
    guard let call else { return }

    if let activityId {
      Task { await Self.update(activityId, to: Self.state(of: call)) }
    } else if !isStarting {
      start(for: call)
    }
  }

  private func start(for call: VoiceCall) {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }

    isStarting = true
    Task {
      let mascot = await mascotPicture(of: call)
      isStarting = false
      guard let current = shownCall, current.botSessionId == call.botSessionId else { return }

      let attributes = VoiceCallActivityAttributes(botName: current.botName, mascot: mascot)
      let content = ActivityContent(state: Self.state(of: current), staleDate: nil)
      activityId = try? Activity.request(attributes: attributes, content: content, pushType: nil).id
    }
  }

  private func mascotPicture(of call: VoiceCall) async -> Data? {
    guard let mascot = environment?.bots.bot(forSession: call.botSessionId, serverId: call.serverId)?.mascot else {
      return nil
    }
    return await BotMascotCallPicture.data(of: mascot, byteLimit: Self.pictureByteLimit)
  }

  private static func state(of call: VoiceCall) -> VoiceCallActivityAttributes.ContentState {
    VoiceCallActivityAttributes.ContentState(isMuted: call.isMuted, liveSince: call.liveSince)
  }

  private func end() {
    guard let ending = activityId else { return }

    activityId = nil
    Task { await Self.end(ending) }
  }

  private func endLeftovers() {
    Task { await Self.end(nil) }
  }

  @concurrent
  private nonisolated static func update(_ id: String, to state: VoiceCallActivityAttributes.ContentState) async {
    for activity in Activity<VoiceCallActivityAttributes>.activities where activity.id == id {
      await activity.update(ActivityContent(state: state, staleDate: nil))
    }
  }

  @concurrent
  private nonisolated static func end(_ id: String?) async {
    for activity in Activity<VoiceCallActivityAttributes>.activities where id == nil || activity.id == id {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }
}
