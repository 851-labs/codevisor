import CodevisorCore
import SwiftUI

struct FeedPersonName: View {
  let person: ServerFeedPerson
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.openChat) private var openChat

  var body: some View {
    let resolver = FeedPersonResolver(environment: environment)
    let name = resolver.name(of: person)
    if let chat = resolver.chat(of: person) {
      Button(name) { Task { await openChat?(chat) } }
        .buttonStyle(FeedLinkButtonStyle())
        .help("Open \(name)")
    } else {
      Text(name)
    }
  }
}

private struct FeedLinkButtonStyle: ButtonStyle {
  @State private var isHovered = false

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .underline(isHovered)
      .opacity(configuration.isPressed ? 0.6 : 1)
      .contentShape(.rect)
      .onHover { isHovered = $0 }
  }
}
