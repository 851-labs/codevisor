import type { TranscriptIOSBuild } from "@codevisor/api"
import { Schema } from "effect"

import { localCallerId } from "./codevisor-agent-caller.js"
import { agentTool, type AgentTool } from "./codevisor-agent-tool.js"

const setup = Schema.Struct({
  project: Schema.String,
  scheme: Schema.String,
  teamId: Schema.String,
  deviceId: Schema.String
})
const build = Schema.Struct({ buildId: Schema.String })
const empty = Schema.Struct({})

export type IOSRequest =
  | { action: "status" | "devices" | "build" }
  | ({ action: "request_setup" } & typeof setup.Type)
  | ({ action: "distribute" } & typeof build.Type)

export interface IOSChat {
  readonly sessionId: string
  readonly signal?: AbortSignal | undefined
  readonly showBuild: (build: TranscriptIOSBuild) => Promise<void>
}

export interface IOSDistribution {
  readonly enabled: () => Promise<boolean>
  readonly invoke: (chat: IOSChat, request: IOSRequest) => Promise<unknown>
}

const iosTool = (
  action: IOSRequest["action"],
  description: string,
  input: Schema.Constraint,
  parse: (args: unknown) => IOSRequest
): AgentTool =>
  agentTool("ios." + action, description, input, ({ context, api }, args) => {
    const sessionId = localCallerId({ context, api }, "ios." + action)
    if (!context.ios || context.remoteCaller)
      throw new Error("Use a Codevisor chat on the Mac with iOS Distribution enabled.")
    return context.ios.service.invoke(
      { sessionId, signal: context.signal, showBuild: context.ios.showBuild },
      parse(args)
    )
  })

export const codevisorIOSTools = [
  iosTool(
    "status",
    "Check Xcode, signing teams, cloud delivery and this chat's iOS setup.",
    empty,
    () => ({ action: "status" })
  ),
  iosTool(
    "devices",
    "List iPhones known to Xcode on this Mac. Device IDs are local references.",
    empty,
    () => ({ action: "devices" })
  ),
  iosTool(
    "request_setup",
    "Select and validate the Xcode project or workspace (relative to this chat), scheme, signing team and iPhone.",
    setup,
    (args) => ({ action: "request_setup", ...Schema.decodeUnknownSync(setup)(args) })
  ),
  iosTool(
    "build",
    "Archive and sign the selected iOS app on this Mac. Pass the returned buildId to ios.distribute to show the Download button.",
    empty,
    () => ({ action: "build" })
  ),
  iosTool(
    "distribute",
    "Show one Download card in this chat. The app stays on the Mac until Download is tapped.",
    build,
    (args) => ({ action: "distribute", ...Schema.decodeUnknownSync(build)(args) })
  )
]
