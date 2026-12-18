import { makeAcpProvider, makeStdioAcpConnectorWithOptions } from "@codevisor/adapter-acp"
import { makeAntigravityProvider } from "@codevisor/adapter-antigravity"
import { makeClaudeProvider } from "@codevisor/adapter-claude"
import { makeCodexConnector, makeCodexProvider } from "@codevisor/adapter-codex"
import { makeCursorProvider } from "@codevisor/adapter-cursor"
import { makeGrokBuildProvider } from "@codevisor/adapter-grok-build"
import {
  harnessKitSelection,
  kitAcpWire,
  kitClaudeQuery,
  kitCodexClient,
  makeHarnessKitProvider,
  makeKitCodexPool,
  makeKitServerPool
} from "@codevisor/adapter-harness-kit"
import { makeMuseProvider } from "@codevisor/adapter-muse"
import { makeOpenCodeProvider, type OpenCodeServer } from "@codevisor/adapter-opencode"
import { makePiProvider } from "@codevisor/adapter-pi"
import { withSessions, type ProviderFactory } from "@codevisor/agent-runtime"

const agentProviderFactories = (
  dataDir: string,
  setting = process.env.CODEVISOR_HARNESS_KIT
): ReadonlyArray<ProviderFactory> => {
  const kit = harnessKitSelection(setting)
  const acp = kit.acp ? { wire: kitAcpWire } : {}
  const connector = makeStdioAcpConnectorWithOptions({
    ...acp,
    authenticationMethod: (harness, env) =>
      harness === "antigravity-acp" && env.GEMINI_API_KEY ? "gemini-api-key" : undefined
  })
  const codex: ProviderFactory = (environment) =>
    makeCodexProvider(environment, {
      ...(kit.codex ? { connector: makeCodexConnector(kitCodexClient) } : {}),
      ...(kit.shared ? { acquire: makeKitCodexPool() } : {})
    })
  const claude = kit.claude ? { openQuery: kitClaudeQuery } : {}
  const factories: ProviderFactory[] = [
    withSessions((environment) => makeAcpProvider(environment, { connector }), kit.acp, undefined, [
      "gemini",
      "opencode-acp",
      "antigravity-acp"
    ]),
    withSessions(makeAntigravityProvider, kit.acp),
    withSessions((environment) => makeClaudeProvider(environment, claude), kit.claude),
    withSessions(codex, kit.codex, { strategy: kit.shared ? "shared" : "per-session" }),
    (environment) => makeCursorProvider(environment, acp),
    (environment) => makeGrokBuildProvider(environment, acp),
    makeMuseProvider,
    withSessions(
      (environment) =>
        makeOpenCodeProvider(environment, {
          ...acp,
          ...(kit.acp && { server: { pool: makeKitServerPool<OpenCodeServer>() } })
        }),
      kit.acp,
      {
        strategy: "shared"
      }
    ),
    makePiProvider
  ]
  if (kit.prototype) factories.push((environment) => makeHarnessKitProvider(environment, dataDir))
  return factories
}

export { agentProviderFactories }
