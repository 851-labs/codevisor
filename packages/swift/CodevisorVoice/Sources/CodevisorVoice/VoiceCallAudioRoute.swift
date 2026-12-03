import AVFoundation
@preconcurrency import WebRTC

@MainActor
enum VoiceCallAudioRoute {
  static func prepare() {
    #if os(iOS)
      let configuration = RTCAudioSessionConfiguration.webRTC()
      configuration.category = AVAudioSession.Category.playAndRecord.rawValue
      configuration.mode = AVAudioSession.Mode.voiceChat.rawValue
      configuration.categoryOptions = [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP]
      RTCAudioSessionConfiguration.setWebRTC(configuration)
    #endif
  }
}
