#if DEBUG
  import AppKit
  import CodevisorClient
  import CodevisorCore
  import CodevisorCoreMac
  import ComposableArchitecture
  import ScreenSharing
  import ScreenSharingConnection
  import SimulatorPane
  import SwiftUI

  struct ReferenceSimulator: View {
    @State private var model: SimulatorPaneModel

    init(machine: ReferenceRun.Machine) {
      let client = CodevisorServerClient(config: .init(baseURL: machine.url), machineId: machine.deviceId)
      _model = State(initialValue: SimulatorPaneModel.preview(client: client, udid: "one", connection: Chart()))
    }

    var body: some View {
      SimulatorPaneView(model: model)
        .toolbar(removing: .title)
        .toolbar { SimulatorPaneToolbar(model: model) { _, _ in } }
    }

    @MainActor
    private final class Chart: SimulatorConnection {
      let phase = SimulatorConnectionPhase.streaming
      let state: ScreenSharingSimulatorState? = ScreenSharingSimulatorState(orientation: .portrait)
      let source: SimulatorScreenSource?
      let frameSize: CGSize? = CGSize(width: 148, height: 320)

      init() {
        var pixels = Data()
        for y in 0..<320 {
          for x in 0..<148 {
            pixels.append(contentsOf: [UInt8(32 + x * 140 / 148), UInt8(48 + y * 165 / 320), 210, 255])
          }
        }
        let image = CGDataProvider(data: pixels as CFData).flatMap { provider in
          CGImage(
            width: 148, height: 320, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: 148 * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
            provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
        }
        source = .image(image)
      }
      func start() {}
      func stop() {}
      func send(_ message: ScreenSharingSimulatorMessage) -> Bool { false }
      func presented(frameSize: CGSize) {}
    }
  }

  struct ReferenceViewer: View {
    @State private var store: StoreOf<ScreenSharingViewer>
    @State private var diagnostics = ScreenSharingViewerDiagnostics()
    @State private var showingDetails = false
    let details: Bool

    init(details: Bool) {
      self.details = details
      var state = ScreenSharingViewer.State(machineName: "Mac Studio")
      state.surface.connection = .live
      state.surface.mode = .view
      state.surface.displays = [
        .init(id: "wide", name: "Studio Display", width: 2560, height: 1440),
        .init(id: "built-in", name: "Built-in Display", width: 1440, height: 900),
        .init(id: "sleep", name: "Projector", width: 1920, height: 1080),
      ]
      state.surface.displayId = "wide"
      _store = State(initialValue: Store(initialState: state) { ScreenSharingViewer() })
    }

    var body: some View {
      testCard
        .aspectRatio(161.0 / 90.0, contentMode: .fit)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.black)
        .navigationTitle("Mac Studio")
        .toolbar {
          ScreenSharingToolbar(
            store: store,
            settings: {
              ScreenSharingMachineSettings(
                name: "Mac Studio", connection: "Direct", address: nil,
                dynamicResolution: false, displays: store.displays.map { .init(id: $0.id, name: $0.name) },
                preferredDisplayId: "wide", lastConnected: nil, sound: nil)
            }, applySettings: { _ in })
        }
        .task {
          updateMetrics()
          if details {
            try? await Task.sleep(for: .seconds(1))
            showingDetails = true
          }
        }
    }

    private var testCard: some View {
      let colors = [0xd1d3d2, 0xd8c045, 0x5ac5c2, 0x56a261, 0xa9619f, 0xc44a51, 0x475da4]
      return HStack(spacing: 0) {
        ForEach(colors.indices, id: \.self) { index in
          let rgb = colors[index]
          VStack(spacing: 0) {
            Color(
              .sRGB, red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255,
              blue: Double(rgb & 255) / 255)
            Color(.sRGB, white: Double(index * 36) / 255)
              .containerRelativeFrame(.vertical) { height, _ in height / 5 }
          }
        }
      }
      .overlay(alignment: .topTrailing) {
        Color.clear.frame(width: 1, height: 1)
          .popover(isPresented: $showingDetails, arrowEdge: .top) {
            ScreenSharingDiagnosticsCards(diagnostics: diagnostics).monospacedDigit().padding(10).frame(width: 300)
          }
          .padding(.trailing, 168)
      }
    }

    private func updateMetrics() {
      let metrics = ScreenSharingMetrics()
      metrics.label("videoSize", "2560 × 1440")
      metrics.label("decoder", "HEVC · Hardware")
      metrics.label("connectTime", "284 ms")
      metrics.observe("decode", milliseconds: 1.2)
      let stats = [
        "v2.engine": "v2", "v2.route": "direct", "v2.roundTripMs": "14", "v2.framesSkipped": "2",
        "v2.recoveredByFEC": "7",
      ]
      diagnostics.update(metrics: metrics.snapshot(), timeline: metrics.timeline, statistics: stats, now: 0)
      diagnostics.update(
        metrics: metrics.snapshot(), timeline: metrics.timeline,
        statistics: stats.merging(["v2.bytesReceived": "602500"]) { _, new in new }, now: 1)
    }
  }
#endif
