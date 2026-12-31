import { mkdirSync } from "node:fs"
import { join } from "node:path"

import { decode, SessionSummary } from "@codevisor/api"
import { fakeHarnessAuth } from "@codevisor/server/src/routes/harness-auth-test-support.js"
import type { RunningCodevisorServer } from "@codevisor/server/src/server-context-types.js"
import {
  bodyId,
  jsonRequest,
  makeServices,
  startWithApp
} from "@codevisor/server/src/test-support.js"
import { expect } from "vitest"

import { homeWithStandIns } from "./stand-in-server.js"

export type TwoAccounts = Awaited<ReturnType<typeof startWithTwoAccounts>>

export const post = (server: RunningCodevisorServer, path: string, body: object = {}) =>
  jsonRequest(server, path, { method: "POST", body: JSON.stringify(body) })

const signInWithKey = async (server: RunningCodevisorServer, label: string) => {
  const account = bodyId(await post(server, "/v1/harnesses/codex/accounts", { label }))
  const signedIn = await post(server, `/v1/harnesses/codex/accounts/${account}/login`, {
    methodId: "apiKey",
    apiKey: "sk-test"
  })
  expect(signedIn.status).toBe(201)
  return account
}

const activate = async (server: RunningCodevisorServer, account: string) => {
  const answer = await post(server, `/v1/harnesses/codex/accounts/${account}/activate`)
  expect(answer.status).toBe(200)
}

export const startWithTwoAccounts = async () => {
  const home = homeWithStandIns(["codex"])
  const { agents, services } = await makeServices("server-a")
  const server = await startWithApp({ ...services, auth: fakeHarnessAuth({}) })
  const personal = await signInWithKey(server, "Personal")
  const work = await signInWithKey(server, "Work")
  await activate(server, personal)
  return { agents, server, services, home, personal, work }
}

export const switchToWork = (running: TwoAccounts) => activate(running.server, running.work)

export const signOut = async (server: RunningCodevisorServer, account: string) => {
  const answer = await post(server, `/v1/harnesses/codex/accounts/${account}/logout`)
  expect(answer.status).toBe(200)
}

export const startChat = async (running: TwoAccounts) => {
  const folder = join(running.home, "recipes")
  mkdirSync(folder)
  await post(running.server, "/v1/projects", {
    id: "recipes",
    name: "Recipes",
    folderPath: folder
  })
  const made = await post(running.server, "/v1/sessions", {
    projectId: "recipes",
    harnessId: "codex",
    title: "Fix login"
  })
  return decode(SessionSummary)(made.body)
}
