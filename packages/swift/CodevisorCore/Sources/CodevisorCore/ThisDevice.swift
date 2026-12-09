import Foundation

#if canImport(UIKit)
  import UIKit
#endif

@MainActor
public enum ThisDevice {
  public static var name: String {
    #if os(macOS)
      Host.current().localizedName ?? ProcessInfo.processInfo.hostName
    #else
      UIDevice.current.name
    #endif
  }
}
