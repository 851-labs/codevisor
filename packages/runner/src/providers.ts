import { makeAcpProvider } from "@codevisor/adapter-acp"
import { makeAntigravityProvider } from "@codevisor/adapter-antigravity"
import { makeClaudeProvider } from "@codevisor/adapter-claude"
import { makeCodexProvider } from "@codevisor/adapter-codex"
import { makeCursorProvider } from "@codevisor/adapter-cursor"
import { makeGrokBuildProvider } from "@codevisor/adapter-grok-build"
import { makeHarnessKitProvider } from "@codevisor/adapter-harness-kit"
import { makeMuseProvider } from "@codevisor/adapter-muse"
import { makeOpenCodeProvider } from "@codevisor/adapter-opencode"
import { makePiProvider } from "@codevisor/adapter-pi"
import type { ProviderFactory } from "@codevisor/agent-runtime"

export const agentProviderFactories = (dataDir: string): ReadonlyArray<ProviderFactory> => [
  makeAcpProvider,
  makeAntigravityProvider,
  makeClaudeProvider,
  makeCodexProvider,
  makeCursorProvider,
  makeGrokBuildProvider,
  (environment) => makeHarnessKitProvider(environment, dataDir),
  makeMuseProvider,
  makeOpenCodeProvider,
  makePiProvider
]
