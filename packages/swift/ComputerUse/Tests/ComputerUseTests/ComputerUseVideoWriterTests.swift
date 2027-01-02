import AVFoundation
import CoreVideo
import Foundation
import ScreenCaptureKit
import Testing
@testable import ComputerUse

@Suite("Computer Use video files", .timeLimit(.minutes(1)))
struct ComputerUseVideoWriterTests {
  @Test("A static screen remains visible for the full recording duration in the MP4")
  func staticDuration() async throws {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("video-\(UUID().uuidString).mp4")
    defer { try? FileManager.default.removeItem(at: url) }
    let completed = AsyncThrowingStream<Double, Error>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let started = AsyncThrowingStream<Bool, Error>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let writer = try ComputerUseVideoWriter(
      url: url, size: CGSize(width: 640, height: 480), fps: 30, reasonForNoPicture: { nil },
      onStarted: {
        started.continuation.yield(true); started.continuation.finish()
      },
      onFinished: {
        completed.continuation.yield($0); completed.continuation.finish()
      },
      onError: {
        started.continuation.finish(throwing: $0); completed.continuation.finish(throwing: $0)
      })
    defer { writer.cancel(); writer.queue.sync {} }
    var pixel: CVPixelBuffer?
    #expect(CVPixelBufferCreate(nil, 640, 480, kCVPixelFormatType_32BGRA, nil, &pixel) == kCVReturnSuccess)
    let frame = try #require(pixel)
    CVPixelBufferLockBaseAddress(frame, [])
    memset(CVPixelBufferGetBaseAddress(frame), 128, CVPixelBufferGetDataSize(frame))
    CVPixelBufferUnlockBaseAddress(frame, [])
    writer.queue.sync { writer.receive(.complete, frame, at: CMTime(seconds: 100, preferredTimescale: 600)) }
    #expect(try await started.stream.first(where: { _ in true }) == true)
    writer.finish(duration: 3)
    #expect(try #require(try await completed.stream.first(where: { _ in true })) >= 3)
    let asset = AVURLAsset(url: url)
    let duration = try await asset.load(.duration)
    #expect(abs(CMTimeGetSeconds(duration) - 3) < 0.1)
    let track = try #require(try await asset.loadTracks(withMediaType: .video).first)
    #expect(try await track.load(.naturalSize) == CGSize(width: 640, height: 480))
    let generator = AVAssetImageGenerator(asset: asset)
    let ending = try await generator.image(at: CMTime(seconds: 2.9, preferredTimescale: 600))
    #expect(ending.image.width == 640)
  }

  @Test("A recording with no captured frames fails instead of publishing an empty MP4")
  func noFrames() async throws {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("video-\(UUID().uuidString).mp4")
    defer { try? FileManager.default.removeItem(at: url) }
    let completed = AsyncThrowingStream<Double, Error>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let writer = try ComputerUseVideoWriter(
      url: url, size: CGSize(width: 640, height: 480), fps: 30, reasonForNoPicture: { nil },
      onStarted: {},
      onFinished: {
        completed.continuation.yield($0); completed.continuation.finish()
      },
      onError: { completed.continuation.finish(throwing: $0) })
    defer { writer.cancel(); writer.queue.sync {} }
    writer.finish(duration: 3)
    await #expect(throws: BridgeError.self) { try await completed.stream.first(where: { _ in true }) }
  }

  @Test("A window that macOS has no picture of fails at once and says why")
  func windowOutOfSight() async throws {
    let failed = AsyncStream<String>.makeStream(bufferingPolicy: .unbounded)
    let writer = try writer(reasonForNoPicture: { "The window is minimized." }, failed: failed.continuation)
    defer { writer.cancel(); writer.queue.sync {} }

    writer.queue.sync {
      writer.receive(.suspended, nil, at: .zero)
      writer.receive(.suspended, nil, at: .zero)
      failed.continuation.finish()
    }

    #expect(await failed.stream.reduce(into: []) { $0.append($1) } == ["The window is minimized."])
  }

  @Test("A window that is hidden in the middle keeps its last picture instead of failing")
  func hiddenInTheMiddle() async throws {
    let failed = AsyncStream<String>.makeStream(bufferingPolicy: .unbounded)
    let writer = try writer(reasonForNoPicture: { "The window is hidden." }, failed: failed.continuation)
    defer { writer.cancel(); writer.queue.sync {} }
    var pixel: CVPixelBuffer?
    #expect(CVPixelBufferCreate(nil, 640, 480, kCVPixelFormatType_32BGRA, nil, &pixel) == kCVReturnSuccess)
    let frame = try #require(pixel)

    writer.queue.sync {
      writer.receive(.complete, frame, at: CMTime(seconds: 1, preferredTimescale: 600))
      writer.receive(.suspended, nil, at: .zero)
      failed.continuation.finish()
    }

    #expect(await failed.stream.reduce(into: []) { $0.append($1) } == [])
  }

  private func writer(
    reasonForNoPicture: @escaping @Sendable () -> String?, failed: AsyncStream<String>.Continuation
  ) throws -> ComputerUseVideoWriter {
    try ComputerUseVideoWriter(
      url: FileManager.default.temporaryDirectory.appendingPathComponent("video-\(UUID().uuidString).mp4"),
      size: CGSize(width: 640, height: 480), fps: 30, reasonForNoPicture: reasonForNoPicture,
      onStarted: {}, onFinished: { _ in }, onError: { failed.yield($0.localizedDescription) })
  }
}
