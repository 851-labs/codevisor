#if os(iOS)
  import CodevisorCore
  import UIKit

  enum ConfigFieldKeyboard {
    static func keyboard(for type: ServerConfigFieldType) -> UIKeyboardType {
      switch type {
      case .email: .emailAddress
      case .url: .URL
      case .number: .decimalPad
      default: .default
      }
    }

    static func contentType(for type: ServerConfigFieldType) -> UITextContentType? {
      switch type {
      case .email: .emailAddress
      case .url: .URL
      default: nil
      }
    }
  }
#endif
