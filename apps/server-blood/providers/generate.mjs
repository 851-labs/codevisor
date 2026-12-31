import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const folder = fileURLToPath(new URL(".", import.meta.url))
const packages = resolve(folder, "../../../packages/harness-manager/node_modules")
const piAi = join(packages, "@earendil-works/pi-ai/dist")
const { builtinProviders } = await import(join(piAi, "providers/all.js"))
const { GITHUB_COPILOT_MODELS } = await import(join(piAi, "providers/github-copilot.models.js"))

const firstQuestion = async (login) => {
  if (login === undefined) return ""
  const asked = Promise.withResolvers()
  login({
    signal: new AbortController().signal,
    notify: () => undefined,
    prompt: async (question) => {
      asked.resolve(question.message)
      throw new Error("Only the question is needed")
    }
  }).catch(() => undefined)
  return asked.promise
}

const row = async ({ id, name, auth }) => {
  const question = await firstQuestion(auth.apiKey?.login)
  return `    PiProvider { id: ${JSON.stringify(id)}, name: ${JSON.stringify(name)}, signs_in: ${auth.oauth !== undefined}, question: ${JSON.stringify(question)} },`
}

const rows = await Promise.all(builtinProviders().map(row))
const models = Object.values(GITHUB_COPILOT_MODELS).map(({ id }) => `    ${JSON.stringify(id)},`)

const source = `namespace server.providers

struct PiProvider { id: str, name: str, signs_in: bool, question: str }

const PI_PROVIDERS: [PiProvider; ${rows.length}] = [
${rows.join("\n")}
]

const COPILOT_MODELS: [str; ${models.length}] = [
${models.join("\n")}
]
`

writeFileSync(join(folder, "pi_catalog.blood"), source)
