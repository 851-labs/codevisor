#if os(macOS)
  import AppKit
  import CodevisorCore
  import SwiftUI

  struct CloudSignInMenu: View {
    let cloud: CloudAccountController
    let signIn: (CloudSignInProvider) -> Void
    let signInWithEmail: () -> Void

    var body: some View {
      let items = Self.items(cloud: cloud, signIn: signIn, signInWithEmail: signInWithEmail)
      CloudSignInMenuButton(title: "Sign In", items: items)
        .fixedSize()
        .disabled(items.isEmpty)
    }

    static func items(
      cloud: CloudAccountController,
      signIn: @escaping (CloudSignInProvider) -> Void,
      signInWithEmail: @escaping () -> Void
    ) -> [CloudSignInMenuItem] {
      var items: [CloudSignInMenuItem] = []
      if cloud.supportsGitHubSignIn {
        items.append(.init(title: "Sign in with GitHub", image: gitHubMark) { signIn(.github) })
      }
      if cloud.supportsAppleSignIn {
        items.append(.init(title: "Sign in with Apple", image: symbol("apple.logo")) { signIn(.apple) })
      }
      if cloud.supportsEmailSignIn {
        items.append(.init(title: "Sign in with Email", image: symbol("envelope"), action: signInWithEmail))
      }
      if cloud.developmentAccountAvailable {
        items.append(
          .init(title: "Use Development Account", image: symbol("hammer")) {
            Task { await cloud.signInWithDevelopmentAccount() }
          })
      }
      return items
    }

    private static var gitHubMark: NSImage? {
      let image = Bundle.module.image(forResource: CodevisorSymbol.gitHubMark.rawValue)
      image?.isTemplate = true
      return image
    }

    private static func symbol(_ name: String) -> NSImage? {
      NSImage(systemSymbolName: name, accessibilityDescription: nil)
    }
  }
#endif
