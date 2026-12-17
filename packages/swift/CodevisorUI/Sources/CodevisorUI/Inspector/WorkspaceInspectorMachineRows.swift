import CodevisorClient
import SwiftUI

public struct WorkspaceInspectorMachineRows: View {
  static let historySlots = 100

  let stats: ServerMachineStats
  let connection: MachineConnectionPresentation?
  let latencyMilliseconds: Double?

  public init(stats: ServerMachineStats, connection: MachineConnectionPresentation?, latencyMilliseconds: Double?) {
    self.stats = stats
    self.connection = connection
    self.latencyMilliseconds = latencyMilliseconds
  }
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  public var body: some View {
    Group {
      WorkspaceInspectorMachineLoad(
        title: "CPU", usedPercent: stats.cpu.usedPercent, history: stats.cpu.history,
        detail: Self.detail(model: stats.cpu.model, cores: stats.cpu.cores))
      if let gpu = stats.gpu {
        WorkspaceInspectorMachineLoad(
          title: "GPU", usedPercent: gpu.usedPercent, history: gpu.history,
          detail: Self.detail(model: gpu.model, cores: gpu.cores))
      }
      WorkspaceInspectorMachineUsageRow(title: "Memory", usage: stats.memory, style: .memory)
      if let disk = stats.disk {
        WorkspaceInspectorMachineUsageRow(title: "Disk", usage: disk, style: .file)
      }
      if let routeName = connection?.routeName {
        LabeledContent {
          Text(routeName)
            .contentTransition(.numericText())
        } label: {
          Self.label("Connection", systemImage: "point.3.filled.connected.trianglepath.dotted")
        }
        .help(connection?.help ?? "")
        .animation(Motion.meter(reduceMotion: reduceMotion), value: routeName)
      }
      if let latencyMilliseconds {
        LabeledContent {
          Text(Self.latencyText(latencyMilliseconds))
            .monospacedDigit()
            .contentTransition(.numericText(value: latencyMilliseconds))
        } label: {
          Self.label("Latency", systemImage: "stopwatch")
        }
        .animation(Motion.meter(reduceMotion: reduceMotion), value: latencyMilliseconds)
      }
      let uptime = Self.uptimeText(stats.uptimeSeconds)
      LabeledContent {
        Text(uptime)
          .monospacedDigit()
          .contentTransition(.numericText(value: stats.uptimeSeconds))
      } label: {
        Self.label("Uptime", systemImage: "clock")
      }
      .animation(Motion.meter(reduceMotion: reduceMotion), value: uptime)
    }
  }

  private static func label(_ title: String, systemImage: String) -> some View {
    Label {
      Text(title)
    } icon: {
      Image(systemName: systemImage).foregroundStyle(.secondary).frame(width: 20).accessibilityHidden(true)
    }
  }

  private static func detail(model: String?, cores: Int?) -> String {
    [model, cores.map { "\($0) cores" }].compactMap { $0 }.joined(separator: " · ")
  }

  static func latencyText(_ milliseconds: Double) -> String {
    let fractionDigits = milliseconds < 10 ? 1 : 0
    return "\(milliseconds.formatted(.number.precision(.fractionLength(fractionDigits)))) ms"
  }

  static func uptimeText(_ seconds: Double) -> String {
    Duration.seconds(seconds).formatted(.units(allowed: [.days, .hours, .minutes], width: .wide, maximumUnitCount: 2))
  }

  static func tint(forPercent percent: Double) -> Color {
    switch percent {
    case 90...: .red
    case 75...: .orange
    default: .accentColor
    }
  }
}

private struct WorkspaceInspectorMachineLoad: View {
  let title: String
  let usedPercent: Double?
  let history: [ServerMachineStats.LoadSample]
  let detail: String
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline) {
        Text(title)
        Spacer()
        Group {
          if let usedPercent {
            Text(Self.percentText(usedPercent))
              .contentTransition(.numericText(value: usedPercent))
          } else {
            Text("Measuring…")
          }
        }
        .monospacedDigit()
        .foregroundStyle(.secondary)
      }
      .animation(Motion.meter(reduceMotion: reduceMotion), value: usedPercent)
      .withoutAnimation(onChangeOf: usedPercent == nil)
      WorkspaceInspectorSparkline(
        values: history.map(\.usedPercent),
        slots: WorkspaceInspectorMachineRows.historySlots,
        tint: WorkspaceInspectorMachineRows.tint(forPercent: usedPercent ?? 0)
      )
      .frame(height: 28)
      Text(
        [detail.isEmpty ? nil : detail, Self.windowText(history).map { "last \($0)" }].compactMap { $0 }
          .joined(separator: " · ")
      )
      .font(.caption)
      .foregroundStyle(.secondary)
    }
    .padding(.vertical, 2)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .accessibilityValue(usedPercent.map { "\(Int($0.rounded())) percent" } ?? "Measuring")
  }

  private static func percentText(_ percent: Double) -> String {
    let text = (percent / 100).formatted(.percent.precision(.fractionLength(0)))
    return String(repeating: "\u{2007}", count: max(0, 3 - text.filter(\.isNumber).count)) + text
  }

  private static func windowText(_ history: [ServerMachineStats.LoadSample]) -> String? {
    guard let first = history.first.flatMap({ try? ServerDateCoding.date(from: $0.at) }),
      let last = history.last.flatMap({ try? ServerDateCoding.date(from: $0.at) }),
      last > first
    else { return nil }
    let seconds = last.timeIntervalSince(first)
    return seconds < 60 ? "\(Int(seconds)) s" : "\(Int((seconds / 60).rounded())) min"
  }
}

private struct WorkspaceInspectorMachineUsageRow: View {
  let title: String
  let usage: ServerMachineStats.Usage
  let style: ByteCountFormatStyle.Style
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var percent: Double {
    usage.totalBytes > 0 ? usage.usedBytes / usage.totalBytes * 100 : 0
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(alignment: .firstTextBaseline) {
        Text(title)
        Spacer()
        Text(text)
          .monospacedDigit()
          .foregroundStyle(.secondary)
          .contentTransition(.numericText(value: usage.usedBytes))
      }
      .animation(Motion.meter(reduceMotion: reduceMotion), value: text)
      WorkspaceInspectorMeter(
        segments: [
          .init(id: "Used", color: WorkspaceInspectorMachineRows.tint(forPercent: percent), value: usage.usedBytes)
        ],
        total: usage.totalBytes
      )
    }
    .padding(.vertical, 2)
    .accessibilityElement(children: .combine)
  }

  private var text: String {
    "\(bytes(usage.usedBytes)) of \(bytes(usage.totalBytes))"
  }

  private func bytes(_ value: Double) -> String {
    Int64(value).formatted(.byteCount(style: style))
  }
}

private struct WorkspaceInspectorSparkline: View {
  let values: [Double]
  let slots: Int
  let tint: Color

  var body: some View {
    GeometryReader { proxy in
      let size = proxy.size
      let step = size.width / CGFloat(max(slots - 1, 1))
      let points = values.suffix(slots).enumerated().map { index, value in
        CGPoint(
          x: size.width - CGFloat(min(values.count, slots) - 1 - index) * step,
          y: size.height * (1 - CGFloat(min(max(value, 0), 100)) / 100))
      }
      ZStack {
        RoundedRectangle(cornerRadius: 4, style: .continuous)
          .fill(.quaternary.opacity(0.5))
        if points.count > 1 {
          Path { path in
            path.move(to: CGPoint(x: points[0].x, y: size.height))
            points.forEach { path.addLine(to: $0) }
            path.addLine(to: CGPoint(x: points[points.count - 1].x, y: size.height))
            path.closeSubpath()
          }
          .fill(LinearGradient(colors: [tint.opacity(0.35), tint.opacity(0.05)], startPoint: .top, endPoint: .bottom))
          Path { path in
            path.addLines(points)
          }
          .stroke(tint, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
        }
      }
      .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
    }
    .accessibilityHidden(true)
  }
}
