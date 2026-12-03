import { join } from "node:path"

import { textToolResult, type AutomationToolProvider } from "@codevisor/automation"
import { browserUseTools, type BrowserUseProvider } from "@codevisor/automation"
import { computerUseTools } from "@codevisor/automation"
import { requireServerResource, type ServerResourceOptions } from "@codevisor/automation"

import { AUTOMATION_SKILLS, type AutomationSkillName } from "./gateway-skill-catalog.js"
import { packagedSkill, type BuiltinSkill } from "./mcp-gateway-skills.js"
import { errorMessage } from "./mcp-support.js"

export type { AutomationSkillName } from "./gateway-skill-catalog.js"

export const BUILTIN_MCP_SERVERS = [
  { id: "browser", name: "Browser Use", kind: "browserUse" as const },
  { id: "computer", name: "Computer Use", kind: "computerUse" as const },
  { id: "codevisor", name: "Codevisor", kind: "codevisor" as const }
] as const

export type BuiltinMcpId = (typeof BUILTIN_MCP_SERVERS)[number]["id"]

export const isBuiltinMcpId = (id: string): id is BuiltinMcpId =>
  BUILTIN_MCP_SERVERS.some((builtin) => builtin.id === id)

const ALWAYS_ON_MCPS = BUILTIN_MCP_SERVERS.filter((builtin) => builtin.id === "codevisor")

export const isAlwaysOnMcp = (id: string): boolean =>
  ALWAYS_ON_MCPS.some((builtin) => builtin.id === id)

export const withoutAlwaysOnMcps = (names: ReadonlySet<string>): ReadonlySet<string> =>
  new Set([...names].filter((name) => !ALWAYS_ON_MCPS.some((builtin) => builtin.name === name)))

export const assertCanDisableMcp = (id: string, enabled: boolean): void => {
  const alwaysOn = ALWAYS_ON_MCPS.find((builtin) => builtin.id === id)
  if (!enabled && alwaysOn !== undefined) throw new Error(`${alwaysOn.name} can’t be turned off`)
}

export const automationSkillPath = (
  id: "browser" | "computer",
  options: ServerResourceOptions = {}
): string => managedSkillPath(id === "browser" ? "browser-use" : "computer-use", options)

export const managedSkillPath = (
  skillName: AutomationSkillName,
  options: ServerResourceOptions = {}
): string => {
  const relative = join("automation-skills", skillName, "SKILL.md")
  return requireServerResource(relative, `${skillName} skill`, options)
}

export const automationSkills = (
  options: ServerResourceOptions = {}
): ReadonlyArray<BuiltinSkill> =>
  AUTOMATION_SKILLS.map((skill) =>
    packagedSkill(
      {
        name: skill.name,
        path: () => managedSkillPath(skill.name, options),
        summary: skill.summary,
        ...("composer" in skill ? { composer: skill.composer } : {})
      },
      skill.gate
    )
  )

export const unavailableBrowserProvider = (cause: unknown): BrowserUseProvider => {
  const detail = errorMessage(cause)
  const unavailable = (): never => {
    throw new Error(detail)
  }
  return {
    id: "browser",
    tools: browserUseTools,
    ensureSetup: async () => unavailable(),
    status: () => ({
      backend: "missing",
      error: detail,
      extensionConnected: false,
      chromeAvailable: false,
      extensionSetupMode: "development"
    }),
    sessionBackend: () => undefined,
    setSessionBackend: () => undefined,
    beginTurn: async () => undefined,
    acceptBrowserHost: (socket) => {
      socket.close(1011, detail)
    },
    acceptExtensionConnection: (socket) => {
      socket.close()
    },
    acceptNativeHostConnection: (socket) => {
      socket.close()
    },
    onExtensionConnectionChange: () => () => undefined,
    openDevelopmentExtensionFolder: unavailable,
    openDevelopmentExtensionPage: unavailable,
    openDevelopmentExtensionInstaller: unavailable,
    openExtensionWebStore: unavailable,
    extensionArchivePath: unavailable,
    extensionIconPath: unavailable,
    configureExtensionRelay: () => undefined,
    invoke: async () => textToolResult(detail, true),
    closeSession: async () => undefined,
    close: async () => undefined
  }
}

export const unavailableComputerProvider = (
  cause: unknown
): AutomationToolProvider & {
  readonly ensureSetup: () => Promise<void>
  readonly status: () => Readonly<Record<string, unknown>>
} => {
  const detail = errorMessage(cause)
  return {
    id: "computer",
    tools: computerUseTools,
    ensureSetup: async () => {
      throw new Error(detail)
    },
    status: () => ({ platform: process.platform, available: false, detail }),
    invoke: async () => textToolResult(detail, true),
    closeSession: async () => undefined,
    close: async () => undefined
  }
}

export const initializeAutomationProvider = <A>(
  name: string,
  initialize: () => A,
  unavailable: (cause: unknown) => A
): A => {
  try {
    return initialize()
  } catch (cause) {
    console.error(`${name} unavailable: ${errorMessage(cause)}`)
    return unavailable(cause)
  }
}
