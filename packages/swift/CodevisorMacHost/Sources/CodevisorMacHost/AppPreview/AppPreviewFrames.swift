import CoreMedia
import Foundation
import QuartzCore
import ScreenCaptureKit
import ScreenSharing

final class AppPreviewFrames: NSObject, SCStreamOutput, @unchecked Sendable {
  private let lock = NSLock()
  private var viewers: [UUID: ScreenSharingV2LatestFrame] = [:]

  func show(to viewer: UUID, _ frames: ScreenSharingV2LatestFrame) { lock.withLock { viewers[viewer] = frames } }

  func hide(from viewer: UUID) { _ = lock.withLock { viewers.removeValue(forKey: viewer) } }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, let frame = Self.frame(sample, receivedAt: CACurrentMediaTime()) else { return }
    for viewer in lock.withLock({ Array(viewers.values) }) { viewer.push(frame) }
  }

  private static func frame(_ sample: CMSampleBuffer, receivedAt: Double) -> ScreenSharingVideoFrame? {
    guard sample.isValid, let pixels = sample.imageBuffer,
      let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]],
      let status = attachments.first?[.status] as? Int,
      status == SCFrameStatus.complete.rawValue || status == SCFrameStatus.started.rawValue
    else { return nil }
    let time = CMTimeConvertScale(sample.presentationTimeStamp, timescale: 1_000_000_000, method: .default)
    guard time.isNumeric, time.value >= 0 else { return nil }
    return ScreenSharingVideoFrame(pixelBuffer: pixels, timestampNs: time.value, receivedAtSeconds: receivedAt)
  }
}
