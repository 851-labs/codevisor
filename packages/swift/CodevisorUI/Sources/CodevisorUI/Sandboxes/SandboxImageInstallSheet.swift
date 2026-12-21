import SwiftUI

struct SandboxImageInstallSheet: View {
  @Environment(\.dismiss) private var dismiss
  @State private var copied = false

  private let title = "Preinstall Codevisor"
  private let instruction = "Add this to your Dockerfile and rebuild."
  private let dockerfile = #"""
    RUN installer=$(mktemp) && \
        curl -fsSL https://www.codevisor.dev/install.sh -o "$installer" && \
        sh "$installer" --sandbox-image && \
        rm -f "$installer"
    """#

  var body: some View {
    #if os(macOS)
      SetupSheetLayout(
        header: SetupSheetHeader(symbol: nil, title: title, subtitle: instruction), width: .wide
      ) {
        code
      } footer: {
        Spacer()
        SheetPrimaryButton("Done") { dismiss() }
      }
      .onExitCommand { dismiss() }
    #else
      NavigationStack {
        ScrollView {
          VStack(spacing: 16) {
            Text(instruction)
            code
          }
          .padding()
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          SheetConfirmToolbarItem("Done") { dismiss() }
        }
      }
      .presentationDetents([.medium, .large])
    #endif
  }

  private var code: some View {
    HStack(alignment: .top, spacing: 0) {
      Text(verbatim: dockerfile)
        .font(.system(.caption, design: .monospaced))
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding([.leading, .vertical], 14)
      copyButton
    }
    .background(Color.cardBackgroundColor, in: RoundedRectangle(cornerRadius: 10))
  }

  private var copyButton: some View {
    Button {
      PlatformPasteboard.copy(dockerfile)
      copied = true
    } label: {
      Image(systemName: copied ? "checkmark" : "doc.on.doc")
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .foregroundStyle(.secondary)
    .accessibilityLabel(copied ? "Copied" : "Copy")
    .help(copied ? "Copied" : "Copy")
    .task(id: copied) {
      guard copied else { return }
      try? await Task.sleep(for: .seconds(1.5))
      copied = false
    }
  }
}
