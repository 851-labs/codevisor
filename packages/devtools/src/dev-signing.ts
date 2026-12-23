import { X509Certificate } from "node:crypto"

import type { CommandRunner } from "./commands.ts"
import { localDevelopmentIdentity } from "./dev-local-identity.ts"

export interface DevelopmentSigning {
  readonly xcodeArguments: ReadonlyArray<string>
  readonly signLocally: boolean
}

export async function resolveDevelopmentSigning(
  capture: CommandRunner["capture"],
  mode = "auto"
): Promise<DevelopmentSigning> {
  switch (mode) {
    case "auto":
      return (await appleDevelopmentSigning(capture)) ?? localSigning
    case "local":
      return localSigning
    case "adhoc":
      console.warn(
        "macOS dev signing: ad-hoc. macOS may require Accessibility permission again after a rebuild."
      )
      return { xcodeArguments: ["CODE_SIGN_IDENTITY=-"], signLocally: false }
    default:
      throw new Error("CODEVISOR_DEV_SIGNING must be auto, local or adhoc.")
  }
}

export async function signLocalDevelopmentApp(
  { capture, run }: CommandRunner,
  appBundle: string,
  directory?: string
): Promise<void> {
  const identity = await localDevelopmentIdentity(capture, directory)
  await run("/usr/bin/codesign", [
    "--force",
    "--sign",
    identity.hash,
    "--keychain",
    identity.keychain,
    "--preserve-metadata=entitlements,flags",
    "--timestamp=none",
    appBundle
  ])
  console.log(`macOS dev signing: self-signed with Codevisor Local Development (${identity.hash})`)
}

async function appleDevelopmentSigning(
  capture: CommandRunner["capture"]
): Promise<DevelopmentSigning | undefined> {
  const listing = await capture("security", ["find-identity", "-v", "-p", "codesigning"])
  for (const line of listing.split("\n")) {
    const match = line.match(developmentIdentity)
    if (!match) continue
    if (line.includes("CSSMERR_")) continue

    const [, hash, name] = match
    const pem = await capture("security", ["find-certificate", "-c", name ?? "", "-p"])
    const team = new X509Certificate(pem).toLegacyObject().subject.OU
    if (typeof team !== "string" || team.length === 0) {
      console.warn(`The ${name} certificate has no signing team identifier.`)
      continue
    }

    console.log(`macOS dev signing: Apple Development (${hash}, team ${team})`)
    return {
      signLocally: false,
      xcodeArguments: [
        `CODE_SIGN_IDENTITY=${hash}`,
        `DEVELOPMENT_TEAM=${team}`,
        "CODE_SIGN_STYLE=Manual",
        "PROVISIONING_PROFILE_SPECIFIER="
      ]
    }
  }
  return undefined
}

const localSigning: DevelopmentSigning = {
  xcodeArguments: ["CODE_SIGN_IDENTITY=-"],
  signLocally: true
}

const developmentIdentity = /[0-9]+\)\s+([0-9A-F]+)\s+"(Apple Development:[^"]+)"/
