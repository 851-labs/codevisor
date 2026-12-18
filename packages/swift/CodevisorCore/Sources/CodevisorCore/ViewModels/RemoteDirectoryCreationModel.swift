import Foundation
import Observation

@MainActor
@Observable
public final class RemoteDirectoryCreationModel {
  public typealias Creator = @Sendable (_ path: String) async throws -> String

  public private(set) var isCreating = false
  public private(set) var errorMessage: String?

  private let machineName: String
  private let create: Creator

  public init(machineName: String, create: @escaping Creator) {
    self.machineName = machineName
    self.create = create
  }

  public static func validationMessage(
    for rawName: String,
    existingNames: Set<String> = []
  ) -> String? {
    let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
    if name.isEmpty {
      return "Enter a folder name."
    }
    if name == "." || name == ".." {
      return "Enter a folder name other than . or ..."
    }
    if name.contains("/") || name.unicodeScalars.contains(where: { $0.value == 0 }) {
      return "The folder name contains an invalid character."
    }
    if existingNames.contains(name) {
      return "A folder named “\(name)” already exists here."
    }
    return nil
  }

  public func clearError() {
    errorMessage = nil
  }

  @discardableResult
  public func createFolder(
    named rawName: String,
    in parentPath: String,
    existingNames: Set<String> = []
  ) async -> String? {
    guard !isCreating else { return nil }
    if let validation = Self.validationMessage(for: rawName, existingNames: existingNames) {
      errorMessage = validation
      return nil
    }

    let name = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
    guard ServerFilePath.isValidName(name, in: parentPath) else {
      errorMessage = "The folder name contains an invalid character."
      return nil
    }
    let path = ServerFilePath.appending(name, to: parentPath)
    isCreating = true
    errorMessage = nil
    defer { isCreating = false }

    do {
      return try await create(path)
    } catch {
      errorMessage = Self.guidance(
        code: serverErrorCode(error),
        fallback: serverErrorMessage(error),
        machineName: machineName
      )
      return nil
    }
  }

  public static func guidance(code: String?, fallback: String, machineName: String) -> String {
    switch code {
    case "permission_denied":
      return "Codevisor on \(machineName) isn't allowed to create a folder here. "
        + "Choose another location or adjust its permissions."
    case "not_a_directory":
      return "A file is in the way. Choose a different folder name or location."
    case "already_exists":
      return "A folder with that name already exists here."
    case "not_found":
      return "This location no longer exists on \(machineName). Go back and choose another folder."
    case "invalid_path":
      return "This folder location isn't valid. Go back and choose another folder."
    default:
      return fallback
    }
  }
}
