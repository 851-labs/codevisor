import { createHash, type Hash } from "node:crypto"
import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

import { binaryIdentity } from "./version-probe.js"

export interface HarnessFingerprint {
  readonly program: string
  readonly project: string
}

interface SettingsPlaces {
  readonly home: (env: NodeJS.ProcessEnv, home: string) => string
  readonly files: ReadonlyArray<string>
  readonly project: ReadonlyArray<string>
}

const PROJECT_ENVIRONMENT = [".envrc", "mise.toml", ".mise.toml"]
const SKILL_FOLDERS = ["skills", "commands"]
const PROJECT_SKILL_OWNERS = [".agents", ".claude", ".codex", ".cursor", ".grok", ".opencode"]
const FARTHEST_PARENT = 12

const folder =
  (variable: string, usual: string): SettingsPlaces["home"] =>
  (env, home) =>
    env[variable]?.trim() || join(home, usual)

const PLACES: Readonly<Record<string, SettingsPlaces>> = {
  "claude-code": {
    home: folder("CLAUDE_CONFIG_DIR", ".claude"),
    files: ["settings.json"],
    project: [".claude/settings.json", ".claude/settings.local.json"]
  },
  codex: {
    home: folder("CODEX_HOME", ".codex"),
    files: ["config.toml"],
    project: [".codex/config.toml"]
  },
  "grok-build": {
    home: folder("GROK_HOME", ".grok"),
    files: ["config.toml", "managed_config.toml"],
    project: [".grok/config.toml"]
  },
  opencode: {
    home: (env, home) => join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), "opencode"),
    files: ["opencode.json", "opencode.jsonc", "config.json"],
    project: [
      "opencode.json",
      "opencode.jsonc",
      ".opencode/opencode.json",
      ".opencode/opencode.jsonc"
    ]
  },
  cursor: {
    home: folder("CURSOR_CONFIG_DIR", ".cursor"),
    files: [],
    project: [".cursor/cli.json"]
  },
  gemini: {
    home: (_env, home) => join(home, ".gemini"),
    files: ["settings.json"],
    project: [".gemini/settings.json"]
  },
  pi: {
    home: folder("PI_CODING_AGENT_DIR", ".pi/agent"),
    files: ["settings.json", "models.json"],
    project: [".pi/settings.json"]
  },
  amp: {
    home: (_env, home) => join(home, ".config/amp"),
    files: ["settings.json"],
    project: [".amp/settings.json"]
  },
  "factory-droid": {
    home: (_env, home) => join(home, ".factory"),
    files: ["settings.json"],
    project: [".factory/settings.json"]
  }
}

export const readHarnessFingerprint = async (
  harnessId: string,
  binary: string | undefined,
  cwd: string,
  env: NodeJS.ProcessEnv
): Promise<HarnessFingerprint> => {
  const places = PLACES[harnessId]
  const userHome = env.HOME ?? homedir()
  const program = createHash("sha256")
  program.update(`${binary ?? ""}\0${binary === undefined ? "" : binaryIdentity(binary)}`)
  if (places !== undefined) {
    const own = places.home(env, userHome)
    await addFiles(program, own, places.files)
    await addSkills(program, own)
  }
  await addSkills(program, join(userHome, ".agents"))

  const project = createHash("sha256")
  for (const directory of projectFolders(cwd, userHome)) {
    await addFiles(project, directory, [...PROJECT_ENVIRONMENT, ...(places?.project ?? [])])
    for (const owner of PROJECT_SKILL_OWNERS) await addSkills(project, join(directory, owner))
  }
  return { program: program.digest("hex"), project: project.digest("hex") }
}

const projectFolders = (cwd: string, userHome: string): ReadonlyArray<string> => {
  const folders: string[] = []
  let current = cwd
  while (folders.length < FARTHEST_PARENT && current !== userHome) {
    folders.push(current)
    const parent = dirname(current)
    if (existsSync(join(current, ".git")) || parent === current) return folders
    current = parent
  }
  return current === userHome && folders.length > 0 ? [cwd] : folders
}

const addFiles = async (
  hash: Hash,
  directory: string,
  names: ReadonlyArray<string>
): Promise<void> => {
  const contents = await Promise.all(names.map((name) => contentOf(join(directory, name))))
  for (const [index, content] of contents.entries()) {
    if (content !== undefined) hash.update(`${names[index]}\0${content.length}\0`).update(content)
  }
}

const addSkills = async (hash: Hash, owner: string): Promise<void> => {
  for (const kind of SKILL_FOLDERS) {
    const names = await readdir(join(owner, kind)).catch((): string[] => [])
    const files = names.toSorted().map((name) => skillFile(kind, name))
    await addFiles(hash, owner, files)
  }
}

const skillFile = (kind: string, name: string): string =>
  name.endsWith(".md") ? join(kind, name) : join(kind, name, "SKILL.md")

const contentOf = (path: string): Promise<Buffer | undefined> =>
  readFile(path).catch(() => undefined)
