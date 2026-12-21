import CodevisorCore
import Foundation
import SwiftUI

public enum SidebarRowDetail: String, CaseIterable, Codable, Identifiable, Sendable {
  case pullRequest
  case machine
  case status
  case project
  case branch
  case handle

  public static let legacyPreferenceKey = "sidebar.rowDetails"
  fileprivate static let worktreePreferenceKey = "sidebar.rowDetail.worktree"
  public static let preferenceKeys = allCases.map(\.preferenceKey) + [legacyPreferenceKey, worktreePreferenceKey]
  public static let defaults = allCases.filter(\.isShownByDefault)

  public static let trailingDetails: [SidebarRowDetail] = [.pullRequest, .machine]
  public static let subtitleDetails: [SidebarRowDetail] = [.status, .project, .branch, .handle]

  public var id: String { rawValue }

  public var preferenceKey: String { "sidebar.rowDetail.\(rawValue)" }

  public var isShownByDefault: Bool { self != .branch }

  public var title: String {
    switch self {
    case .pullRequest: "PR"
    case .machine: "Machine"
    case .status: "Status"
    case .project: "Project"
    case .branch: "Branch"
    case .handle: "Handle"
    }
  }

  public var icon: Image {
    switch self {
    case .pullRequest: CodevisorSymbol.gitPullRequest.image
    case .machine: Image(systemName: "desktopcomputer")
    case .status: Image(systemName: "bolt.circle")
    case .project: Image(systemName: EntitySystemSymbol.projectList)
    case .branch: CodevisorSymbol.gitBranch.image
    case .handle: Image(systemName: "at")
    }
  }
}

extension ClientPreferences {
  public var sidebarRowDetails: [SidebarRowDetail] {
    SidebarRowDetail.allCases.filter(isSidebarRowDetailShown)
  }

  public func isSidebarRowDetailShown(_ detail: SidebarRowDetail) -> Bool {
    if let shown = valueIfPresent(forKey: detail.preferenceKey, as: Bool.self) { return shown }
    if detail == .handle, let shown = valueIfPresent(forKey: SidebarRowDetail.worktreePreferenceKey, as: Bool.self) {
      return shown
    }
    guard let legacy = valueIfPresent(forKey: SidebarRowDetail.legacyPreferenceKey, as: [String].self) else {
      return detail.isShownByDefault
    }
    return legacy.contains(detail.rawValue) || (detail == .handle && legacy.contains("worktree"))
  }

  public func setSidebarRowDetail(_ detail: SidebarRowDetail, shown: Bool) {
    set(shown, forKey: detail.preferenceKey)
  }

  public func setSidebarRowDetails(_ shown: [SidebarRowDetail]) {
    for detail in SidebarRowDetail.allCases {
      setSidebarRowDetail(detail, shown: shown.contains(detail))
    }
  }
}
