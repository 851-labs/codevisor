import { builtInHarness } from "./built-in-harness.mjs"
import { cloneUrl } from "./clone-input.mjs"
import { plainText } from "./question-fields.mjs"
import { validId } from "./records.mjs"
export const profileRequest = /^@sandbox-profiles:([\w-]{0,128}):([\w-]{0,128})$/
export const launchRequest = /^@sandbox-(start|check):([a-f0-9-]{36})$/

export function sandboxRoute(route) {
  return profileRequest.test(route) || launchRequest.test(route)
}

const allowed = new Set(["id", "projectId", "projectName", "repoUrl", "profileId", "harnessId"])
export function validSandboxStart(body) {
  return (
    typeof body?.id === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(body.id) &&
    Object.keys(body).every((key) => allowed.has(key)) &&
    validId(body.profileId) &&
    validId(body.projectId) &&
    plainText(body.projectName, 256) &&
    body.projectName.trim().length > 0 &&
    (body.repoUrl === undefined || cloneUrl(body.repoUrl) === body.repoUrl) &&
    (body.harnessId === undefined || builtInHarness(body.harnessId))
  )
}
