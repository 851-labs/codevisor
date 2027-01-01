import { join } from "node:path"

import { bundleApp, clientLibraries } from "../../../scripts/release/blood-app/bundle.mjs"
import { designatedRequirement, signApp } from "../../../scripts/release/blood-app/sign.mjs"

const [published, programs, folder, publicKey, bloodServer] = process.argv.slice(2)
const { REAL_CLIENT } = process.env
if (publicKey === undefined) {
  throw new Error(
    "usage: make-standin.mjs <published app> <programs> <signed folder> <public key> [<Blood server>]"
  )
}
if (folder.endsWith(".app"))
  throw new Error("macOS would list it as a second Codevisor: leave out .app")

const resources = join(published, "Contents/Resources")
bundleApp({
  folder,
  program: REAL_CLIENT ?? join(programs, "standin"),
  libraries: clientLibraries(REAL_CLIENT),
  updater: join(programs, "codevisor-update"),
  icons: resources,
  server: bloodServer ?? join(resources, "server"),
  version: "1.0.0",
  build: 900_000,
  publicKey
})
signApp(folder)

const [before, after] = [published, folder].map(designatedRequirement)
if (before !== after) throw new Error(`Another identity:\n${before}\n${after}`)
console.log(`Signed, with the same requirement as the published app:\n${after}`)
