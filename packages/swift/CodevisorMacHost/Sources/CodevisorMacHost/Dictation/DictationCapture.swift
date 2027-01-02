import AVFoundation

final class DictationCapture: NSObject, DictationMicrophone, AVCaptureAudioDataOutputSampleBufferDelegate,
  @unchecked Sendable
{
  private enum Hearing {
    case nothing
    case listener(@Sendable (DictationHeard) -> Void, DictationPieces)
  }

  private enum Device {
    case closed
    case open(AVCaptureSession, watchers: [any NSObjectProtocol], tell: @Sendable (DictationHeard) -> Void)
  }

  private let control = DispatchQueue(label: "app.codevisor.dictation.microphone", qos: .userInitiated)
  private let sound = DispatchQueue(label: "app.codevisor.dictation.sound", qos: .userInitiated)
  private var device = Device.closed
  private var hearing = Hearing.nothing

  func ask() async throws(DictationFailure) {
    guard AVCaptureDevice.default(for: .audio) != nil else { throw .noDevice }
    guard await AVCaptureDevice.requestAccess(for: .audio) else { throw .microphoneDenied }
  }

  func open(_ hear: @escaping @Sendable (DictationHeard) -> Void) {
    sound.async { self.hearing = .listener(hear, DictationPieces()) }
    control.async { self.connect(hear) }
  }

  func close(_ closed: @escaping @Sendable () -> Void) {
    sound.async {
      self.hearRest()
      closed()
    }
    control.async { self.disconnect() }
  }

  func captureOutput(
    _ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection
  ) {
    guard case .listener(let hear, var pieces) = hearing, let bytes = try? sampleBuffer.dataBuffer?.dataBytes() else {
      return
    }
    let samples = bytes.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
    pieces.add(samples).forEach { hear(.sound($0)) }
    hearing = .listener(hear, pieces)
  }

  private func hearRest() {
    if case .listener(let hear, var pieces) = hearing, let rest = pieces.rest() { hear(.sound(rest)) }
    hearing = .nothing
  }

  private func connect(_ tell: @escaping @Sendable (DictationHeard) -> Void) {
    guard let microphone = AVCaptureDevice.default(for: .audio),
      let input = try? AVCaptureDeviceInput(device: microphone)
    else { return tell(.failed(.noDevice)) }
    let session = AVCaptureSession()
    let output = AVCaptureAudioDataOutput()
    guard session.canAddInput(input), session.canAddOutput(output) else { return tell(.failed(.noDevice)) }
    output.audioSettings = Self.settings
    output.setSampleBufferDelegate(self, queue: sound)
    session.addInput(input)
    session.addOutput(output)
    device = .open(session, watchers: watch(session, microphone), tell: tell)
    session.startRunning()
  }

  private func disconnect() {
    guard case .open(let session, let watchers, _) = device else { return }
    device = .closed
    watchers.forEach(NotificationCenter.default.removeObserver)
    session.stopRunning()
  }

  private func watch(_ session: AVCaptureSession, _ microphone: AVCaptureDevice) -> [any NSObjectProtocol] {
    let center = NotificationCenter.default
    let gone = center.addObserver(
      forName: AVCaptureDevice.wasDisconnectedNotification, object: microphone, queue: nil
    ) { [weak self] _ in self?.openNext() }
    let broken = center.addObserver(
      forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: nil
    ) { [weak self] _ in self?.tellBroken() }
    return [gone, broken]
  }

  private func openNext() {
    control.async {
      guard case .open(_, _, let tell) = self.device else { return }
      self.disconnect()
      self.connect(tell)
    }
  }

  private func tellBroken() {
    control.async {
      guard case .open(_, _, let tell) = self.device else { return }
      tell(.failed(.refused(DictationMessage.microphone)))
    }
  }

  private static var settings: [String: Any] {
    [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVSampleRateKey: DictationSound.samplesPerSecond,
      AVNumberOfChannelsKey: 1,
      AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false,
      AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false,
    ]
  }
}
