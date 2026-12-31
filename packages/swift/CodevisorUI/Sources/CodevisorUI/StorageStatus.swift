import CodevisorCore
import SwiftUI

struct StorageStatus: View {
  let storage: MachineStorage

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let move = storage.storage?.move {
        StorageMoveProgress(move: move, onCancel: { Task { await storage.cancelMove() } })
      } else if let disk = storage.disk {
        StorageDiskDetail(disk: disk, isConnected: storage.storage?.connected != false)
      }
      if let problem {
        Text(problem).foregroundStyle(.red)
      }
    }
    .font(.callout)
    .foregroundStyle(.secondary)
  }

  private var problem: String? {
    storage.errorMessage ?? storage.storage?.failure
  }
}

private struct StorageDiskDetail: View {
  let disk: ServerStorageDisk
  let isConnected: Bool

  var body: some View {
    if isConnected {
      ViewThatFits(in: .horizontal) {
        Text([folder, freeSpace].compactMap(\.self).joined(separator: " · ")).lineLimit(1)
        Text(freeSpace ?? folder).lineLimit(1).truncationMode(.middle)
      }
    } else {
      Text("Not connected. Connect it to use these workspaces.")
    }
  }

  private var folder: String {
    (disk.folder as NSString).abbreviatingWithTildeInPath
  }

  private var freeSpace: String? {
    disk.freeBytes.map { "\($0.formatted(.byteCount(style: .file))) free" }
  }
}

private struct StorageMoveProgress: View {
  let move: ServerStorageMove
  let onCancel: () -> Void

  var body: some View {
    HStack(spacing: 8) {
      ProgressView(value: fraction) {
        Text(label).monospacedDigit()
      }
      .progressViewStyle(.linear)
      .frame(maxWidth: 260)
      if move.state == .copying {
        Button("Cancel", systemImage: "xmark.circle.fill", action: onCancel)
          .labelStyle(.iconOnly)
          .buttonStyle(.plain)
          .help("Cancel")
      }
    }
  }

  private var fraction: Double? {
    guard move.state == .copying, move.totalBytes > 0 else { return nil }
    return min(1, Double(move.copiedBytes) / Double(move.totalBytes))
  }

  private var label: String {
    switch move.state {
    case .copying where move.totalBytes == 0: "Getting ready to move…"
    case .copying: "Moving \(size(move.copiedBytes)) of \(size(move.totalBytes))"
    case .switching: "Finishing up. Chats are paused for a moment."
    case .cleaning: "Removing the old copy…"
    }
  }

  private func size(_ bytes: Int64) -> String {
    bytes.formatted(.byteCount(style: .file))
  }
}
