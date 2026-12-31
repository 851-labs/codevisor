import { fileURLToPath } from "node:url"

const packages = fileURLToPath(new URL("../../packages", import.meta.url))

export const packageSources = {
  alias: [
    {
      find: /^@codevisor\/(automation|chat-core|db|mcp|runner)\/src\//,
      replacement: `${packages}/$1/src/`
    }
  ]
}
