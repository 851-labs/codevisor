import { appendFile, readFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import {
  AppStoreConnectError,
  appStoreClient,
  deliverInternalBuild,
  findApp
} from "./app-store-connect.mjs"
import {
  assertAlphaUpload,
  fileSHA256,
  testFlightConfiguration,
  verifyBuildRecord
} from "./ios-testflight-config.mjs"
import { prepareAlphaUpload, UploadLimitReached } from "./testflight-upload.mjs"

assertAlphaUpload(process.env)
const configuration = testFlightConfiguration(process.argv[2])
const directory = resolve(process.argv[3] ?? "tmp/build/ios/testflight/export")
const label = `${configuration.version} (${configuration.buildNumber})`

try {
  await publish()
} catch (error) {
  if (error instanceof UploadLimitReached) await reportUploadLimit()
  else if (error instanceof AppStoreConnectError) reportAppleError(error)
  else if (error.cause instanceof AppStoreConnectError) {
    console.error(error.message)
    reportAppleError(error.cause)
  } else throw error
}

async function publish() {
  const ipa = join(directory, "Codevisor.ipa")
  const record = JSON.parse(await readFile(join(directory, "testflight-build.json"), "utf8"))
  verifyBuildRecord(record, configuration, await fileSHA256(ipa))

  const client = appStoreClient(configuration)
  const app = await findApp(client, configuration.bundleId)
  if (!app.id || record.appId !== app.id)
    throw new Error("The prepared artifact belongs to a different App Store Connect app.")

  const upload = prepareAlphaUpload(process.env.TAG, record, configuration, ipa)
  const { group } = await deliverInternalBuild(client, record, upload, {
    onProgress: console.log,
    groupId: process.env.CODEVISOR_TESTFLIGHT_INTERNAL_GROUP_ID || undefined
  })

  console.log(`Internal TestFlight ${label} is processed and assigned to ${group.attributes.name}.`)
  console.log(`https://appstoreconnect.apple.com/apps/${app.id}/testflight`)
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "delivered=true\n")
}

async function reportUploadLimit() {
  const message = `Skipped TestFlight upload of ${label}. Apple's daily upload limit is reached.`
  console.log(`::warning title=TestFlight upload skipped::${message}`)
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${message}\n`)
}

function reportAppleError(error) {
  console.error(
    `TestFlight ${label} ${error.summary}. Check TestFlight and API access before retrying.`
  )
  process.exitCode = 1
}
