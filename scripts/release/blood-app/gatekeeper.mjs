import { execFileSync, spawnSync } from "node:child_process"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { IDENTITY } from "./identity.mjs"

export function gatekeeperProblems({ status, assessment, signer }) {
  const problems = []
  if (!status.includes("assessments enabled"))
    problems.push("Gatekeeper is off on this Mac, so its answer says nothing")
  if (!/: accepted$/m.test(assessment)) problems.push("Gatekeeper refuses the app")
  if (/^override=/m.test(assessment)) problems.push("Gatekeeper was told to let everything pass")
  if (!/^source=Notarized Developer ID$/m.test(assessment))
    problems.push("Gatekeeper doesn't take the app for a notarized one")
  if (signer !== IDENTITY.team) problems.push(`the app is signed by ${signer ?? "nobody"}`)
  return problems
}

export function checkAsDownloaded(app) {
  const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Safari;`
  execFileSync("xattr", ["-w", "com.apple.quarantine", mark, app])
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" })
  const ticket = outputOf("xcrun", ["stapler", "validate", app])
  const assessment = outputOf("spctl", ["--assess", "--type", "execute", "--verbose=4", app])
  console.log(ticket.text + assessment.text)
  const signature = outputOf("codesign", ["-d", "--verbose=4", app]).text
  const problems = gatekeeperProblems({
    status: outputOf("spctl", ["--status"]).text,
    assessment: assessment.text,
    signer: /^TeamIdentifier=(.+)$/m.exec(signature)?.[1]
  })
  if (ticket.code !== 0) problems.push("no ticket of Apple is stapled to the app")
  if (problems.length > 0) throw new Error(`${app}:\n${problems.join("\n")}`)
}

function outputOf(program, words) {
  const { status, stdout, stderr } = spawnSync(program, words, { encoding: "utf8" })
  return { code: status, text: `${stdout}${stderr}` }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [app] = process.argv.slice(2)
  if (app === undefined) throw new Error("usage: gatekeeper.mjs <Codevisor.app>")
  checkAsDownloaded(resolve(app))
  console.log(`${app} opens on a Mac that downloaded it`)
}
