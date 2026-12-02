import { spawn } from "node:child_process"

import type { CloudSecrets } from "./secret-names.js"

export interface SecretSink {
  readonly name: string
  readonly write: (secrets: CloudSecrets) => Promise<void>
}

export const flySink = (app: string, flyctl = "flyctl"): SecretSink => ({
  name: `Fly app ${app}`,
  write: (secrets) =>
    piped(flyctl, ["secrets", "import", "--stage", "--app", app], flyImport(secrets))
})

export const onePasswordSink = (vault: string, title: string, op = "op"): SecretSink => ({
  name: `1Password vault ${vault}`,
  write: (secrets) =>
    piped(
      op,
      ["item", "create", "--vault", vault, "--format", "json"],
      onePasswordItem(title, secrets)
    )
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

const tripleQuoted = (name: string, value: string): string => {
  if (value.includes('"""')) throw new Error(`${name} can't be imported: it contains """`)
  return `"""${value}"""`
}

const piped = (command: string, args: ReadonlyArray<string>, input: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"] })
    child.once("error", reject)
    child.once("exit", (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.slice(0, 2).join(" ")} exited with ${code}`))
    })
    child.stdin.end(input)
  })
