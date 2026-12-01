#if os(macOS)
  import AppKit
  import CodevisorCore
  import SwiftUI

  extension View {
    public func cloudSignInMenu(isPresented: Binding<Bool>, cloud: CloudAccountController) -> some View {
      modifier(CloudSignInMenuPresentation(cloud: cloud, isPresented: isPresented))
    }
  }

  struct CloudSignInMenuPresentation: ViewModifier {
    let cloud: CloudAccountController
    @Binding var isPresented: Bool
    @State private var authentication = CloudAuthenticationCoordinator()
    @State private var menu = CloudSignInMenuButton.Coordinator()
    @State private var anchor = CloudSignInMenuAnchor.Reference()
    @State private var showsEmailSignIn = false

    func body(content: Content) -> some View {
      content
        .background(CloudSignInMenuAnchor(reference: anchor))
        .onChange(of: isPresented) { _, presented in
          guard presented else { return }
          isPresented = false
          Task { @MainActor in present() }
        }
        .sheet(isPresented: $showsEmailSignIn) { CloudEmailAuthSheet(cloud: cloud) }
    }

    private func present() {
      guard let view = anchor.view else { return }
      menu.items = CloudSignInMenu.items(cloud: cloud, signIn: start) { showsEmailSignIn = true }
      menu.popUp(below: view, alignment: .center)
    }

    private func start(_ provider: CloudSignInProvider) {
      Task { await authentication.signIn(provider: provider, cloud: cloud) }
    }
  }

  struct CloudSignInMenuAnchor: NSViewRepresentable {
    final class Reference {
      weak var view: NSView?
    }

    let reference: Reference

    func makeNSView(context: Context) -> NSView {
      let view = NSView()
      reference.view = view
      return view
    }

    func updateNSView(_ view: NSView, context: Context) {
      reference.view = view
    }
  }
#endif
