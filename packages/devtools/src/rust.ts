import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)

type Installed = (root: string) => Promise<string | undefined>

export interface RustOptions {
  readonly platform?: string
  readonly installed?: Installed
}

export async function missingRust(
  root: string,
  { platform = process.platform, installed = installedRust }: RustOptions = {}
): Promise<string | undefined> {
  const pinned = await pinnedRust(root)
  const found = await installed(root)
  if (found !== undefined && !isOlder(found, pinned)) return undefined

  const here = found === undefined ? "and finds none" : `and finds only ${found}`
  return `This build needs Rust ${pinned} ${here}. Install it with: ${installCommand(platform, pinned)}`
}

export async function requireRust(root: string): Promise<void> {
  const missing = await missingRust(root)
  if (missing === undefined) return
  console.error(missing)
  process.exit(1)
}

async function pinnedRust(root: string): Promise<string> {
  const text = await readFile(join(root, "rust-toolchain.toml"), "utf8")
  const channel = /^channel = "([\d.]+)"$/m.exec(text)?.[1]
  if (channel === undefined) throw new Error("rust-toolchain.toml has no version")
  return channel
}

async function installedRust(root: string): Promise<string | undefined> {
  const said = await run("cargo", ["--version"], { cwd: root }).catch(() => undefined)
  return /^cargo (\d+\.\d+\.\d+)/.exec(said?.stdout ?? "")?.[1]
}

const isOlder = (found: string, pinned: string): boolean =>
  found.localeCompare(pinned, "en", { numeric: true }) < 0

function installCommand(platform: string, version: string): string {
  const options = `--profile minimal --default-toolchain ${version}`
  if (platform === "win32")
    return `winget install -e --id Rustlang.Rustup --custom "${options}", and open a new terminal`
  return `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y ${options} && . "$HOME/.cargo/env"`
}
