#if os(macOS)
  import CodevisorCore
  import SwiftUI

  public struct CloudSignInControl: View {
    let cloud: CloudAccountController
    @State private var authentication = CloudAuthenticationCoordinator()
    @State private var isSigningIn = false
    @State private var showsEmailSignIn = false

    public init(cloud: CloudAccountController) {
      self.cloud = cloud
    }

    public var body: some View {
      CloudSignInMenu(cloud: cloud, signIn: start) { showsEmailSignIn = true }
        .disabled(isSigningIn || cloud.isCloudSigningIn)
        .sheet(isPresented: $showsEmailSignIn) { CloudEmailAuthSheet(cloud: cloud) }
    }

    private func start(_ provider: CloudSignInProvider) {
      guard !isSigningIn else { return }
      isSigningIn = true
      Task {
        await authentication.signIn(provider: provider, cloud: cloud)
        isSigningIn = false
      }
    }
  }
#endif
