import CodevisorClient
import CodevisorCloud
import Foundation

@MainActor
final class CloudProjectCopy {
  private var provider: () -> (any CloudMachineProviding)? = { nil }
  private var publish: ([CloudAccountProject]) -> Void = { _ in }
  private var isRefreshing = false

  func connect(
    to provider: @escaping () -> (any CloudMachineProviding)?,
    publish: @escaping ([CloudAccountProject]) -> Void
  ) {
    self.provider = provider
    self.publish = publish
  }

  func refresh() async {
    guard !isRefreshing, let client = provider()?.sandboxClient else { return }
    isRefreshing = true
    defer { isRefreshing = false }
    guard let projects = try? await client.accountProjects() else { return }
    publish(projects)
  }
}
