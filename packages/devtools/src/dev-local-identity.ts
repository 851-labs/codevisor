import { spawnSync } from "node:child_process"
import { chmod, mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { withArtifactLock } from "./artifact-lock.ts"
import type { CommandRunner } from "./commands.ts"
import { pathExists } from "./files.ts"

interface LocalIdentity {
  readonly hash: string
  readonly keychain: string
}

const identityName = "Codevisor Local Development"
const validityDays = 3650
const identityLine = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"(?: \(CSSMERR_TP_NOT_TRUSTED\))?\s*$/

export async function localDevelopmentIdentity(
  capture: CommandRunner["capture"],
  directory = join(homedir(), ".codevisor-development", "signing")
): Promise<LocalIdentity> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700)
  const keychain = join(directory, "local.keychain-db")
  return withArtifactLock(join(directory, "setup.lock"), async () => {
    if (await pathExists(keychain)) {
      await capture("/usr/bin/security", ["unlock-keychain", "-p", "", keychain])
      const hash = await findLocalIdentity(capture, keychain)
      if (hash) return { hash, keychain }
      throw new Error(
        `No usable ${identityName} identity in ${keychain}. Check the keychain before changing signing modes.`
      )
    }

    await capture("/usr/bin/security", ["create-keychain", "-p", "", keychain])
    await chmod(keychain, 0o600)

    console.log(`Creating a self-signed ${identityName} identity in ${keychain}.`)
    try {
      createLocalIdentity(keychain)
      const hash = await findLocalIdentity(capture, keychain)
      if (!hash) throw new Error(`Cannot find ${identityName} after import`)
      return { hash, keychain }
    } catch (error) {
      await capture("/usr/bin/security", ["delete-keychain", keychain])
      throw error
    }
  })
}

async function findLocalIdentity(
  capture: CommandRunner["capture"],
  keychain: string
): Promise<string | undefined> {
  const identities = await capture("/usr/bin/security", [
    "find-identity",
    "-p",
    "codesigning",
    keychain
  ])
  for (const line of identities.split("\n")) {
    const match = line.match(identityLine)
    if (match?.[2] === identityName) return match[1]
  }
  return undefined
}

function createLocalIdentity(keychain: string): void {
  const generated = spawnSync("/usr/bin/openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-sha256",
    "-days",
    String(validityDays),
    "-subj",
    `/CN=${identityName}`,
    "-addext",
    "basicConstraints=critical,CA:FALSE",
    "-addext",
    "keyUsage=critical,digitalSignature",
    "-addext",
    "extendedKeyUsage=critical,codeSigning",
    "-keyout",
    "/dev/stdout"
  ])
  if (generated.status !== 0) throw new Error("Could not generate a code signing certificate")

  try {
    const imported = spawnSync(
      "/usr/bin/security",
      ["import", "/dev/stdin", "-k", keychain, "-f", "pemseq", "-x", "-T", "/usr/bin/codesign"],
      { input: generated.stdout, encoding: "utf8" }
    )
    if (imported.error) throw imported.error
    if (imported.status !== 0) throw new Error(`Keychain import failed: ${imported.stderr.trim()}`)
  } finally {
    generated.stdout.fill(0)
  }
}
