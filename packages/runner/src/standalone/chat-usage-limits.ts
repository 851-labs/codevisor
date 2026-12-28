import { unavailableUsageLimits, type HarnessAccountContext } from "@codevisor/agent-runtime"
import type { HarnessUsageLimits } from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect, Schema } from "effect"

import type { ChatBinding } from "./chat-bindings.js"
import type { ChatCommandsOptions } from "./chat-commands.js"

type Host = Pick<ChatCommandsOptions, "runtime" | "account" | "sessionRequest">

export const chatUsageLimits = async (
  host: Host,
  id: string,
  binding: ChatBinding
): Promise<HarnessUsageLimits> => {
  const { harnessId, cwd } = binding
  const account = await usageAccount(host, id, binding).catch((cause: unknown) => {
    if (cause instanceof HttpFailure && [403, 404].includes(cause.status)) throw cause
    return unavailableUsageLimits(
      harnessId,
      "Reconnect this harness account to check usage limits."
    )
  })
  if (account && "state" in account) return account

  const limits = await Effect.runPromise(
    host.runtime.readHarnessUsageLimits(harnessId, cwd, account)
  ).catch(() => unavailableUsageLimits(harnessId, "Couldn't read account usage limits."))
  if (!account) return limits
  return { ...limits, accountId: account.id }
}

const usageAccount = async (
  { account, sessionRequest }: Host,
  id: string,
  binding: ChatBinding
): Promise<HarnessAccountContext | HarnessUsageLimits | undefined> => {
  if (binding.harnessId !== "claude-code" || !sessionRequest) return account?.(binding, id)

  const current = decodeClaude(await sessionRequest(id, "agent-access", "", {}))
  const assigned = current.cwd === binding.cwd && current.assignmentId === binding.assignmentId
  if (!assigned) throw new HttpFailure(403, "This chat assignment changed")
  if (current.authMethod === "apiKey")
    return {
      ...unavailableUsageLimits(
        binding.harnessId,
        "Claude subscription usage requires an OAuth account."
      ),
      accountId: current.accountId
    }
  return {
    id: current.accountId,
    profileKind: "managed",
    env: { CLAUDE_CODE_OAUTH_TOKEN: current.accessToken }
  }
}

const decodeClaude = Schema.decodeUnknownSync(
  Schema.Struct({
    kind: Schema.Literal("agent"),
    harnessId: Schema.Literal("claude-code"),
    assignmentId: Schema.NonEmptyString,
    accountId: Schema.NonEmptyString,
    cwd: Schema.NonEmptyString,
    authMethod: Schema.optionalKey(Schema.String),
    accessToken: Schema.NonEmptyString
  })
)
