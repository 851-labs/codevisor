#!/usr/bin/env node
import { runManagedMachine } from "@codevisor/runner/managed"

await runManagedMachine(async (machine) => {
  const { serveManagedMachine } = await import("./managed-server.js")
  return serveManagedMachine(machine)
})
