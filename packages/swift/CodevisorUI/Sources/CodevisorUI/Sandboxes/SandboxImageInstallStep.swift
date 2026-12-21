import SwiftUI

struct SandboxImageInstallStep: View {
  private let dockerfile = #"""
    RUN installer=$(mktemp) && \
        curl -fsSL https://www.codevisor.dev/install.sh -o "$installer" && \
        sh "$installer" --sandbox-image && \
        rm -f "$installer"
    """#

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text("Preinstall Codevisor")
        Spacer()
        CodeHeaderCopyButton(text: dockerfile)
      }
      Text("For faster starts, add this step to your Linux Dockerfile as root after installing curl, Git and sudo.")
        .font(.caption)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
      Text(verbatim: dockerfile)
        .font(.system(.caption, design: .monospaced))
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}
