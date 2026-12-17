import { execFileSync, spawnSync } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { alphaTag, releaseView, TESTFLIGHT_UPLOAD_ASSET } from "./alpha-release.mjs"
import { isUploadLimitError, withSigningKey } from "./ios-testflight-config.mjs"

export class UploadLimitReached extends Error {}

export function prepareAlphaUpload(tag, record, configuration, ipa) {
  const { version, buildNumber, sourceRevision, appId, bundleId, teamId, ipaSHA256, internalOnly } =
    record
  if (tag !== alphaTag({ version, build: buildNumber }))
    throw new Error("The TestFlight artifact does not match the selected Alpha tag.")

  const receipt = {
    tag,
    version,
    buildNumber,
    sourceRevision,
    appId,
    bundleId,
    teamId,
    ipaSHA256,
    internalOnly
  }
  if (hasUploadReceipt(receipt)) {
    console.log(`Verified the TestFlight upload receipt for ${tag}. Resuming delivery.`)
    return undefined
  }

  return async () => {
    const outcome = await withSigningKey(configuration, (keyPath) =>
      upload(ipa, configuration, keyPath)
    )
    console.log(`${tag}: ${outcome}. Saving the TestFlight upload receipt.`)
    await saveUploadReceipt(receipt, dirname(ipa))
  }
}

function hasUploadReceipt(receipt) {
  const { tag } = receipt
  const release = releaseView(tag)
  if (release?.isDraft !== false || release.isPrerelease !== true || !Array.isArray(release.assets))
    throw new Error(`Expected a published Alpha prerelease for ${tag}.`)
  if (!release.assets.some((asset) => asset.name === TESTFLIGHT_UPLOAD_ASSET)) return false

  const saved = downloadReceipt(tag)
  if (!isDeepStrictEqual(saved, receipt))
    throw new Error(
      `TestFlight upload receipt for ${tag} does not match the verified iOS artifact.`
    )
  return true
}

function downloadReceipt(tag) {
  try {
    return JSON.parse(
      github("download", tag, "--pattern", TESTFLIGHT_UPLOAD_ASSET, "--output", "-")
    )
  } catch {
    throw new Error(
      `Cannot download or parse the TestFlight upload receipt for ${tag}. Check the release asset and permissions.`
    )
  }
}

async function saveUploadReceipt(receipt, directory) {
  const file = join(directory, TESTFLIGHT_UPLOAD_ASSET)
  await writeFile(file, JSON.stringify(receipt, null, 2) + "\n")
  try {
    github("upload", receipt.tag, file)
  } catch {
    if (!hasUploadReceipt(receipt))
      throw new Error(
        `Could not confirm the TestFlight upload receipt on ${receipt.tag}. Check the release assets and rerun delivery.`
      )
    console.log(
      `Confirmed the existing upload receipt on ${receipt.tag} after a GitHub upload error.`
    )
  }
}

function github(...args) {
  return execFileSync("gh", ["release", ...args], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: 60_000
  })
}

function upload(ipa, configuration, keyPath) {
  const { keyId, issuerId, buildNumber } = configuration
  const args = [
    "altool",
    "--upload-app",
    "-f",
    ipa,
    "-t",
    "ios",
    "--apiKey",
    keyId,
    "--apiIssuer",
    issuerId
  ]
  const result = spawnSync("xcrun", args, {
    env: { ...process.env, API_PRIVATE_KEYS_DIR: dirname(keyPath) },
    encoding: "utf8",
    timeout: 20 * 60_000
  })
  if (result.error || result.signal)
    throw new Error(
      `TestFlight upload interrupted (${result.error?.code ?? result.signal}). Check Apple and rerun delivery.`
    )
  if (result.status === 0) return "Apple accepted the upload"

  const output = `${result.stdout}\n${result.stderr}`
  if (isUploadLimitError(output)) throw new UploadLimitReached()
  if (isMatchingDuplicate(output, buildNumber))
    return "Apple reported a duplicate for this build number"
  const previous = /^\s*previousBundleVersion\s*:\s*(\d+)\s*$/m.exec(output)
  if (previous && previous[1] !== buildNumber)
    throw new Error(
      `TestFlight upload of ${buildNumber} failed with code ${result.status}. Apple reports a previous build of ${previous[1]}. Check App Store Connect.`
    )
  const codes = output.match(/\b(?:9\d{4}|ENTITY_ERROR\.[A-Z_.]+)\b/g) ?? []
  throw new Error(
    `TestFlight upload of ${buildNumber} exited with code ${result.status}. Apple errors: ${[...new Set(codes)].join(", ") || "unknown"}. Check App Store Connect.`
  )
}

function isMatchingDuplicate(output, buildNumber) {
  const fields = new Map([
    ["status", "409"],
    ["pointer", "/data/attributes/cfBundleVersion"],
    ["code", "ENTITY_ERROR.ATTRIBUTE.INVALID.DUPLICATE"],
    ["previousBundleVersion", buildNumber]
  ])
  const seen = new Set()
  for (const line of output.split(/\r?\n/)) {
    const field = /^\s*(status|pointer|(?:iris-)?code|previousBundleVersion)\s*:\s*(.*?)\s*$/.exec(
      line
    )
    if (field) {
      const name = field[1].replace("iris-", "")
      if (field[2] !== fields.get(name)) return false
      seen.add(name)
    }
    if (/\bERROR:/i.test(line) && !duplicateMessage(line, buildNumber)) return false
  }
  return seen.size === fields.size
}

function duplicateMessage(line, buildNumber) {
  if (/Failed to upload package\.$|ExitFailure \(31\)$/.test(line)) return true
  const match =
    /The bundle version must be higher than the previously uploaded version: [‘'"](\d+)[’'"]\./.exec(
      line
    )
  return match?.[1] === buildNumber
}
