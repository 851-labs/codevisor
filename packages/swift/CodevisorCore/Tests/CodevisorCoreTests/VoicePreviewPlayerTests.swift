import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Voice previews", .timeLimit(.minutes(1)))
struct VoicePreviewPlayerTests {
  let fake = SyncFakeServerClient(projects: [], sessions: [])
  let sound = FakeVoicePreviewSound()
  let previews: VoicePreviewPlayer

  init() {
    previews = VoicePreviewPlayer(client: fake, sound: sound)
  }

  @Test("Hearing a voice plays the machine's sample of it, and pressing again stops it")
  func playsAndStops() async {
    await previews.toggle("halo")

    #expect(previews.playingVoice == "halo")
    #expect(previews.isLoading == false)
    #expect(sound.played == [Data("halo".utf8)])

    await previews.toggle("halo")

    #expect(previews.playingVoice == nil)
    #expect(sound.isPlaying == false)
  }

  @Test("A voice that finishes its line stops on its own, and plays again without asking the machine twice")
  func finishesAndReplays() async {
    await previews.toggle("halo")
    sound.finish()

    #expect(previews.playingVoice == nil)

    await previews.toggle("halo")

    #expect(previews.playingVoice == "halo")
    #expect(sound.played.count == 2)
    #expect(fake.previewedVoices == ["halo"])
  }

  @Test("A sample the machine can't make shows why and plays nothing")
  func refused() async {
    fake.voicePreviewHandler = { _ in throw RefusedVoiceCall() }

    await previews.toggle("halo")

    #expect(previews.playingVoice == nil)
    #expect(previews.isLoading == false)
    #expect(previews.errorMessage == RefusedVoiceCall().errorDescription)
    #expect(sound.played.isEmpty)
  }
}
