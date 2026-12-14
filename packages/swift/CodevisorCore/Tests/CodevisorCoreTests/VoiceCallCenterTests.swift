import CodevisorTestSupport
import Foundation
import Synchronization
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Voice calls", .timeLimit(.minutes(1)))
struct VoiceCallCenterTests {
  let fake = SyncFakeServerClient(projects: [], sessions: [])
  let audio = FakeVoiceCallAudio()
  let release: Bot
  let calls: VoiceCallCenter

  init() throws {
    release = try #require(Bot(serverId: CodevisorMachine.local.id, record: .fixture(name: "Release")))
    let navigation = NavigationFixture()
    let machines = MachineController(
      store: InMemoryStore(), projectList: navigation.projectList, workspaceSync: navigation.workspaceSync,
      clientFactory: { [fake] _ in fake })
    calls = VoiceCallCenter(machines: machines, sleep: { _ in })
    calls.makeAudio = { [audio] in audio }
    fake.voiceCallHandler = { request in
      ServerVoiceCall(id: "call-1", sessionId: request.sessionId, sdp: "answer to \(request.sdp)")
    }
  }

  @Test("Calling a bot sends this device's offer to the bot's machine and goes live on its answer")
  func connects() async {
    await calls.start(with: release)

    #expect(calls.activeCall(with: release)?.phase == .live)
    #expect(audio.acceptedAnswer == "answer to offer")
    #expect(calls.failureMessage(with: release) == nil)
  }

  @Test("A call the machine refuses shows why and lets go of the microphone")
  func refused() async {
    fake.voiceCallHandler = { _ in throw RefusedVoiceCall() }

    await calls.start(with: release)

    #expect(calls.activeCall(with: release) == nil)
    #expect(calls.failureMessage(with: release) == RefusedVoiceCall().errorDescription)
    #expect(audio.isHungUp)
  }

  @Test("A call whose request is cut off on the way to the machine is sent again")
  func retriesAnInterruptedStart() async {
    let attempts = Mutex(0)
    fake.voiceCallHandler = { request in
      let attempt = attempts.withLock { count in
        count += 1
        return count
      }
      if attempt == 1 { throw URLError(.networkConnectionLost) }
      return ServerVoiceCall(id: "call-2", sessionId: request.sessionId, sdp: "answer")
    }

    await calls.start(with: release)

    #expect(calls.activeCall(with: release)?.phase == .live)
    #expect(calls.failureMessage(with: release) == nil)
    #expect(audio.acceptedAnswer == "answer")
  }

  @Test("Muting silences the microphone, and ending the call hangs up here and on the machine")
  func mutesAndEnds() async {
    await calls.start(with: release)

    calls.toggleMute()
    #expect(audio.isMuted)
    #expect(calls.activeCall(with: release)?.isMuted == true)

    calls.end()
    await fake.voiceCallEnded.wait()

    #expect(calls.activeCall(with: release) == nil)
    #expect(calls.failureMessage(with: release) == nil)
    #expect(audio.isHungUp)
    #expect(fake.endedVoiceCalls == ["call-1"])
  }

  @Test("A call that drops ends with the reason")
  func drops() async {
    await calls.start(with: release)

    audio.onEnded?("The call's connection was lost.")
    await fake.voiceCallEnded.wait()

    #expect(calls.activeCall(with: release) == nil)
    #expect(calls.failureMessage(with: release) == "The call's connection was lost.")
    #expect(fake.endedVoiceCalls == ["call-1"])
  }

  @Test("A call reads Connecting, then Listening, Speaking while the bot's voice is heard, and Muted")
  func status() async {
    #expect(calls.status == nil)

    await calls.start(with: release)
    #expect(calls.status == .listening)

    audio.onLevel?(VoiceCallLevel(microphone: 0, speaker: 0.2))
    #expect(calls.status == .speaking)
    #expect(calls.levels.level.speaker == 0.2)

    calls.toggleMute()
    #expect(calls.status == .speaking)

    hearSilence(samples: VoiceCallLevels.pauseSamples - 1)
    #expect(calls.status == .speaking)
    hearSilence(samples: 1)
    #expect(calls.status == .muted)

    calls.end()
    #expect(calls.status == nil)
    #expect(calls.levels.level == .silent)
  }

  @Test("A call keeps only the last few seconds of levels for its waveform, newest last")
  func recentLevels() async {
    await calls.start(with: release)

    hearSilence(samples: VoiceCallLevels.recentSamples)
    audio.onLevel?(VoiceCallLevel(microphone: 0.3, speaker: 0))

    #expect(calls.levels.recent.count == VoiceCallLevels.recentSamples)
    #expect(calls.levels.recent.last == VoiceCallLevel(microphone: 0.3, speaker: 0))
    #expect(calls.levels.recent.first == .silent)
  }

  private func hearSilence(samples: Int) {
    for _ in 0..<samples { audio.onLevel?(.silent) }
  }
}
