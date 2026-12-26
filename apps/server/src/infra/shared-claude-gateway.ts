import { SharedCredentialError } from "@codevisor/harness-manager"
import { makeClaudeGateway } from "@codevisor/machine-routes"

export { chatGatewayUrl, claudeGatewayRoute } from "@codevisor/machine-routes"

export const makeSharedClaudeGateway = (
  options: Omit<Parameters<typeof makeClaudeGateway>[0], "isSignedOut">
) => makeClaudeGateway({ ...options, isSignedOut })

const isSignedOut = (cause: unknown): boolean =>
  cause instanceof SharedCredentialError &&
  (cause.reason === "reauthenticate" || cause.reason === "revoked")
