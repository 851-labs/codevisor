import CoreImage
import Foundation
import ScreenCaptureKit

final class ComputerUseFirstFrame: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private enum Wait {
    case idle
    case waiting(CheckedContinuation<CGImage, Error>)
    case over
  }

  private let queue = DispatchQueue(label: "computer-use.first-frame")
  private var wait = Wait.idle

  static func windowImage(filter: SCContentFilter, configuration: SCStreamConfiguration) async throws -> CGImage {
    do {
      return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
    } catch {
      guard let image = try? await ComputerUseFirstFrame().image(filter: filter, configuration: configuration) else {
        throw error
      }
      return image
    }
  }

  private func image(filter: SCContentFilter, configuration: SCStreamConfiguration) async throws -> CGImage {
    configuration.pixelFormat = kCVPixelFormatType_32BGRA
    let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
    try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    try await stream.startCapture()
    defer { stream.stopCapture { _ in } }
    return try await withCheckedThrowingContinuation { continuation in
      queue.async {
        guard case .idle = self.wait else { return continuation.resume(throwing: BridgeError("The capture ended.")) }
        self.wait = .waiting(continuation)
      }
      queue.asyncAfter(deadline: .now() + 2) {
        self.finish(.failure(BridgeError("macOS has no picture of the window.")))
      }
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard let pixels = sampleBuffer.imageBuffer, isComplete(sampleBuffer) else { return }
    let picture = CIImage(cvPixelBuffer: pixels)
    guard let image = CIContext().createCGImage(picture, from: picture.extent) else { return }
    finish(.success(image))
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    queue.async { self.finish(.failure(error)) }
  }

  private func finish(_ result: Result<CGImage, Error>) {
    guard case let .waiting(continuation) = wait else { return }
    wait = .over
    continuation.resume(with: result)
  }

  private func isComplete(_ sampleBuffer: CMSampleBuffer) -> Bool {
    let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false)
    let frame = (attachments as? [[SCStreamFrameInfo: Any]])?.first
    return frame?[.status] as? Int == SCFrameStatus.complete.rawValue
  }
}
