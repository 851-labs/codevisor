import AVFoundation
import ComputerUse
import Foundation
import ScreenCaptureKit

final class MovieStream: NSObject, SCStreamDelegate, @unchecked Sendable {
  private let writer: ComputerUseVideoWriter
  private let measured: @Sendable (Int) -> Void
  private let failure: @Sendable (Error) -> Void
  private let clock = ContinuousClock()
  private let created = ContinuousClock.now
  private let url: URL
  private var stream: SCStream?

  init(
    url: URL, source: ComputerUseRecordingSource, width: Int, height: Int, fps: Int,
    started: @escaping @Sendable () -> Void,
    finished: @escaping @Sendable (Double) -> Void, failed: @escaping @Sendable (Error) -> Void,
    measured: @escaping @Sendable (Int) -> Void
  ) throws {
    self.url = url
    self.measured = measured
    failure = failed
    writer = try ComputerUseVideoWriter(
      url: url, size: CGSize(width: width, height: height),
      fps: fps, reasonForNoPicture: { source.reasonForNoPicture() }, onStarted: started, onFinished: finished,
      onError: failed)
    super.init()
  }

  @MainActor func start(filter: SCContentFilter, width: Int, height: Int, fps: Int, cursor: Bool) throws {
    let config = SCStreamConfiguration()
    config.width = width
    config.height = height
    config.minimumFrameInterval = CMTime(value: 1, timescale: Int32(fps))
    config.showsCursor = cursor
    config.capturesAudio = false
    config.scalesToFit = true
    config.queueDepth = 3
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.ignoreShadowsSingleWindow = true
    let capture = SCStream(filter: filter, configuration: config, delegate: self)
    try capture.addStreamOutput(writer, type: .screen, sampleHandlerQueue: writer.queue)
    stream = capture
    capture.startCapture { [failure] error in
      if let error { failure(error) }
    }
  }

  func measure() { writer.queue.async { [url, measured] in measured(movieBytes(url)) } }

  @MainActor func stop(duration: Double) {
    stream?.stopCapture { [writer, failure] error in
      if let error { failure(error) } else { writer.finish(duration: duration) }
    }
  }

  @MainActor func cancel() {
    stream?.stopCapture { _ in }
    writer.cancel()
    writer.queue.async { [url] in try? FileManager.default.removeItem(at: url) }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    let native = error as NSError
    if native.domain == SCStreamErrorDomain && native.code == SCStreamError.userStopped.rawValue {
      let elapsed = created.duration(to: clock.now).components
      writer.finish(duration: Double(elapsed.seconds) + Double(elapsed.attoseconds) / 1e18)
    } else {
      failure(error)
    }
  }
}
