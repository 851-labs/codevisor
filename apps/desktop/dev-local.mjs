import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync
} from "node:fs"
import { basename, join } from "node:path"

import { developmentBundle } from "./dev-bundle.mjs"

export function localBuild(repo, platform = process.platform, arch = process.arch) {
  const missing = (file) => !existsSync(join(repo, file))
  return {
    server: missing("apps/server/dist/main.js") || missing("packages/runner/dist/main.js"),
    net: missing("packages/net/native/" + platform + "-" + arch + "/codevisor_net.node"),
    windows:
      platform === "win32" &&
      [
        "packages/processes/dist/codevisor-processes.exe",
        "packages/automation/dist/codevisor-desktop.exe",
        "packages/automation/dist/codevisor-browser-host.exe",
        "packages/adapter-opencode/dist/codevisor-claude-agent.exe"
      ].some(missing)
  }
}

export function validateLocalOptions(values) {
  if (!values["local-server"]) return
  for (const key of ["profile", "server", "welcome", "connect"]) {
    if (values[key] !== undefined)
      throw new Error("--local-server cannot be combined with --" + key + ".")
  }
}

export function localEnvironment(repo, inherited) {
  const root = localStorage(repo)
  const profile = join(root, "client")
  const environment = Object.fromEntries(
    Object.entries(inherited).filter(([key]) => !/^(CODEVISOR|HERDMAN)_/i.test(key))
  )
  return {
    ...environment,
    CODEVISOR_DESKTOP_REPO: repo,
    CODEVISOR_DESKTOP_WORKTREE: basename(repo),
    CODEVISOR_DESKTOP_CLOUD: "",
    CODEVISOR_DESKTOP_CALLBACK: developmentBundle(repo, profile, "").scheme,
    CODEVISOR_DESKTOP_DATA: profile,
    CODEVISOR_DESKTOP_LOCAL_NODE: realpathSync(process.execPath)
  }
}

function localStorage(repo) {
  let root = repo
  for (const part of ["tmp", "desktop", "local-server"]) {
    root = join(root, part)
    try {
      mkdirSync(root, { mode: 0o700 })
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    }
    requireDirectory(root)
  }
  const marker = join(root, ".codevisor-rust-local")
  const folder = lstatSync(root)
  if (
    process.platform !== "win32" &&
    (folder.uid !== process.getuid() || (folder.mode & 0o077) !== 0)
  )
    throw new Error("Expected a private local server directory at " + root)
  const signature = "codevisor-rust-local-v1\n"
  if (readdirSync(root).length === 0) {
    try {
      writeFileSync(marker, signature, { mode: 0o600, flag: "wx" })
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    }
  }
  const stat = lstatSync(marker, { throwIfNoEntry: false })
  if (
    !stat?.isFile() ||
    stat.size !== signature.length ||
    readFileSync(marker, "utf8") !== signature
  )
    throw new Error("Unrecognized local server directory. Check " + root)
  const profile = join(root, "client")
  if (lstatSync(profile, { throwIfNoEntry: false })) requireDirectory(profile)
  return root
}

function requireDirectory(path) {
  if (!lstatSync(path).isDirectory() || realpathSync(path) !== path)
    throw new Error("Expected an unredirected directory at " + path)
}
