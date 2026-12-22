import AVFoundation
import Observation

@MainActor @Observable
final class FileVideoFrame {
  private let player: AVPlayer
  private let generator: AVAssetImageGenerator
  private var track: AVAssetTrack?
  private var mappings: [CMTimeMapping] = []
  private(set) var duration: CMTime
  private(set) var time: CMTime
  private var displayed: CMTime?

  init?(player: AVPlayer) {
    guard let item = player.currentItem else { return nil }
    self.player = player
    duration = item.duration
    time = player.currentTime()
    generator = AVAssetImageGenerator(asset: item.asset)
    generator.appliesPreferredTrackTransform = true
    let side = FileMarkupSnapshot.maximumSide
    generator.maximumSize = CGSize(width: side, height: side)
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero
  }

  var isSeeking: Bool { displayed != time }
  var canScrub: Bool { duration.isNumeric && duration > .zero }
  var canStepBack: Bool { adjacent(-1) != nil }
  var canStepForward: Bool { adjacent(1) != nil }

  func capture() async -> FileMarkupSnapshot? {
    player.pause()
    let asset = generator.asset
    track = try? await asset.loadTracks(withMediaType: .video).first
    if let segments = try? await track?.load(.segments) {
      mappings = segments.filter { !$0.isEmpty }.map(\.timeMapping)
    }
    if !canScrub, let length = try? await asset.load(.duration) { duration = length }
    time = bounded(player.currentTime())
    return await frame()
  }

  func seek(seconds: Double) {
    let target = CMTime(seconds: seconds, preferredTimescale: 600_000)
    time = bounded(target)
  }

  func step(_ count: Int64) {
    if let next = adjacent(count) { time = next }
  }

  func frame() async -> FileMarkupSnapshot? {
    let target = time
    guard target.isNumeric, !Task.isCancelled else { return nil }
    generator.cancelAllCGImageGeneration()
    let result: (image: CGImage, actualTime: CMTime)? = await withCheckedContinuation { continuation in
      generator.generateCGImageAsynchronously(for: target) { image, actualTime, _ in
        continuation.resume(returning: image.map { ($0, actualTime) })
      }
    }
    guard !Task.isCancelled, time == target else { return nil }
    guard let result, result.actualTime.isNumeric else {
      if let displayed { time = displayed }
      return nil
    }
    if displayed != nil {
      player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { _ in }
    }
    displayed = target
    let seconds = max(0, Int(result.actualTime.seconds))
    let context = String(format: "at %02dm%02ds", seconds / 60, seconds % 60)
    return FileMarkupSnapshot(image: result.image, context: context)
  }

  private func bounded(_ target: CMTime) -> CMTime {
    guard canScrub else { return target }
    let end = duration - CMTime(value: 1, timescale: max(600_000, duration.timescale))
    return max(.zero, min(target, end))
  }

  private func adjacent(_ count: Int64) -> CMTime? {
    guard let mapping = mappings.first(where: { $0.target.containsTime(time) }) else { return nil }
    let mediaTime = CMTimeMapTimeFromRangeToRange(time, fromRange: mapping.target, toRange: mapping.source)
    guard let cursor = track?.makeSampleCursor(presentationTimeStamp: mediaTime),
      cursor.stepInPresentationOrder(byCount: count) == count
    else { return nil }
    let result = CMTimeMapTimeFromRangeToRange(
      cursor.presentationTimeStamp, fromRange: mapping.source, toRange: mapping.target)
    return result >= .zero && result < duration ? result : nil
  }
}
