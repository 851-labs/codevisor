import { appendFileSync, mkdirSync } from "node:fs"
import { join, resolve } from "node:path"

import { buildApp } from "../mac/build-app.mjs"
import { exerciseHelper } from "../mac/exercise.mjs"
import { checkClient } from "./build.mjs"
import { packApp } from "./mac-payload.mjs"
import { prepareSigning, verifyLocalApp } from "./mac-verify.mjs"
import { smokeBlood } from "./smoke.mjs"

const folder = resolve("dist/local")
const file = join(folder, "blood-app.bin")
const reopened = resolve("dist/local-check")
const attempt = process.env.GITHUB_RUN_ATTEMPT

checkClient()
mkdirSync(folder, { recursive: true })
const contents = await buildApp(folder)
verifyLocalApp(contents, process.env)
const digest = packApp(contents, file, process.env)
mkdirSync(join(reopened, "dist"), { recursive: true })
const distribution = join(reopened, "dist/blood")
prepareSigning(file, distribution, {
  ...process.env,
  BLOOD_BUILD_ATTEMPT: attempt,
  BLOOD_BUILD_SHA256: digest
})
smokeBlood({ root: reopened, local: "unsigned" })
await exerciseHelper(join(distribution, "Codevisor Blood.app/Contents/Helpers/CodevisorReader"))

console.log("Verified local app", digest)
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${digest}\nattempt=${attempt}\n`)
