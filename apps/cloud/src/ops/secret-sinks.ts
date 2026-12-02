import { spawn } from "node:child_process"

import { z } from "zod"

import type { CloudSecrets } from "./secret-names.js"

export interface SecretSink {
  readonly name: string
  readonly check: () => Promise<void>
  readonly write: (secrets: CloudSecrets) => Promise<void>
}

export const flySink = (app: string, flyctl = "flyctl"): SecretSink => ({
  name: `Fly app ${app}`,
  check: async () => {
    if ((process.env.FLY_API_TOKEN ?? "") === "") throw new Error("FLY_API_TOKEN is empty")
    await piped(flyctl, ["secrets", "list", "--app", app], "", [])
    await piped(
      flyctl,
      ["secrets", "import", "--stage", "--app", app],
      `${canaryName}="""${new Date().toISOString()}"""`,
      []
    )
    await piped(flyctl, ["secrets", "unset", "--stage", "--app", app, canaryName], "", [])
  },
  write: async (secrets) => {
    await piped(
      flyctl,
      ["secrets", "import", "--stage", "--app", app],
      flyImport(secrets),
      valuesOf(secrets)
    )
  }
})

export const onePasswordSink = (vault: string, title: string, op = "op"): SecretSink => ({
  name: `1Password vault ${vault}`,
  check: async () => {
    const created = await piped(
      op,
      ["item", "create", "--vault", vault, "--format", "json"],
      canaryItem(),
      []
    )
    const { id } = CreatedItem.parse(JSON.parse(created))
    await piped(op, ["item", "delete", id, "--vault", vault], "", [])
  },
  write: async (secrets) => {
    await piped(
      op,
      ["item", "create", "--vault", vault, "--format", "json"],
      onePasswordItem(title, secrets),
      valuesOf(secrets),
      { keepOutput: false }
    )
  }
})

export const flyImport = (secrets: CloudSecrets): string =>
  Object.entries(secrets.values)
    .map(([name, value]) => `${name}=${tripleQuoted(name, value)}`)
    .join("\n")

export const onePasswordItem = (title: string, secrets: CloudSecrets): string =>
  JSON.stringify({
    title,
    category: "SECURE_NOTE",
    fields: Object.entries(secrets.values).map(([name, value]) => ({
      id: name,
      label: name,
      type: "CONCEALED",
      value
    }))
  })

export const redacted = (text: string, values: ReadonlyArray<string>): string =>
  values
    .filter((value) => value.length > 0)
    .toSorted((first, second) => second.length - first.length)
    .reduce((current, value) => current.split(value).join("[redacted]"), text)

const canaryName = "CLOUD_SECRETS_PREFLIGHT"

const CreatedItem = z.object({ id: z.string().min(1) })

const canaryItem = (): string =>
  JSON.stringify({
    title: "Codevisor cloud secrets preflight",
    category: "SECURE_NOTE",
    fields: []
  })

const valuesOf = (secrets: CloudSecrets): string[] => Object.values(secrets.values)

const tripleQuoted = (name: string, value: string): string => {
  if (value.includes('"""')) throw new Error(`${name} can't be imported: it contains """`)
  return `"""${value}"""`
}

const piped = (
  command: string,
  args: ReadonlyArray<string>,
  input: string,
  secretValues: ReadonlyArray<string>,
  options: { readonly keepOutput: boolean } = { keepOutput: true }
): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: [input === "" ? "ignore" : "pipe", options.keepOutput ? "pipe" : "ignore", "pipe"]
    })
    let output = ""
    let errors = ""
    child.stdout?.on("data", (chunk) => (output += String(chunk)))
    child.stderr?.on("data", (chunk) => (errors += String(chunk)))
    child.stdin?.on("error", () => undefined)
    child.once("error", reject)
    child.once("close", (code) => {
      if (code === 0) return resolve(output)
      const reason = redacted(errors.trim(), secretValues).slice(-2_000)
      reject(new Error(`${command} ${args.slice(0, 2).join(" ")} exited with ${code}: ${reason}`))
    })
    child.stdin?.end(input)
  })
