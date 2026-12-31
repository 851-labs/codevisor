import CodevisorCore
import CoreTransferable
import Foundation

public nonisolated struct PickedMediaFile: Transferable {
  public let url: URL

  public static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .data) { received in
      let directory = CodevisorAppVariant.temporaryURL()
        .appendingPathComponent("ComposerAttachments", isDirectory: true)
        .appendingPathComponent(UUID().uuidString, isDirectory: true)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let url = directory.appendingPathComponent(received.file.lastPathComponent)
      try FileManager.default.copyItem(at: received.file, to: url)
      return PickedMediaFile(url: url)
    }
  }

  public func discard() {
    try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
  }
}
