import { execFileSync } from "node:child_process"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "vitest"

import { makeCommandRunner } from "./commands.ts"
import { localDevelopmentIdentity } from "./dev-local-identity.ts"
import { signLocalDevelopmentApp } from "./dev-signing.ts"

it.runIf(process.platform === "darwin")(
  "keeps the same local signing requirement across different builds without trusting a root",
  async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "codevisor-signing-"))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const directory = join(root, "signing")
    const { capture, run } = makeCommandRunner(root)
    const first = await localDevelopmentIdentity(capture, directory)
    onTestFinished(async () => {
      await capture("/usr/bin/security", ["delete-keychain", first.keychain])
    })
    const executable = join(root, "Codevisor")
    const build = async (source: string) => {
      execFileSync("/usr/bin/clang", ["-x", "c", "-", "-o", executable], { input: source })
      await signLocalDevelopmentApp({ capture, run }, executable, directory)
      return execFileSync("/usr/bin/codesign", ["-d", "-r-", executable], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      }).trim()
    }

    const requirement = await build("int main(void) { return 0; }")
    await capture("/usr/bin/security", ["lock-keychain", first.keychain])
    expect(await build("int main(void) { return 1; }")).toBe(requirement)
    expect(requirement).toContain(first.hash.toLowerCase())
    expect((await stat(directory)).mode & 0o077).toBe(0)
    expect((await stat(first.keychain)).mode & 0o077).toBe(0)
  }
)
