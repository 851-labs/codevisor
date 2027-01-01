enum ComputerUseConsent {
  @TaskLocal static var renew: (@Sendable () throws -> Void)?
}
