import { randomUUID } from "node:crypto"

import { CommandExitError, NotFoundError, Sandbox, Template, type SandboxInfo } from "e2b"

import { shellQuote } from "./bootstrap.js"
import { sizedTemplateName, type E2bClient, type E2bSandboxInfo, type E2bSize } from "./e2b.js"
import { linuxImageInstall } from "./linux-image.js"
import type { ExecResult } from "./provider.js"

export const e2bSdkClient = (apiKey: string): E2bClient => ({
  sizedTemplate: async (template, size, serverVersion) => {
    if (serverVersion) {
      const prepared = await runtimeTemplate(apiKey, template, size, serverVersion).catch(
        () => undefined
      )
      if (prepared) return prepared
    }
    const name = sizedTemplateName(template, size)
    if (await Template.exists(name, { apiKey })) return name
    await Template.build(Template().fromTemplate(template), name, { apiKey, ...size })
    return name
  },
  create: async (template, options) => {
    const sandbox = await Sandbox.create(template, {
      apiKey,
      ...options,
      lifecycle: pauseOnTimeout
    })
    return sandboxInfo(await sandbox.getInfo())
  },
  runAsRoot: async (sandboxId, script, options) => {
    const sandbox = await Sandbox.connect(sandboxId, { apiKey })
    const command = await withStdinFile(sandbox, script, options.stdin)
    return runCommand(sandbox, command, options.timeoutMs)
  },
  info: async (sandboxId) => {
    try {
      return sandboxInfo(await Sandbox.getInfo(sandboxId, { apiKey }))
    } catch (cause) {
      if (cause instanceof NotFoundError) return undefined
      throw cause
    }
  },
  pause: async (sandboxId) => {
    await Sandbox.pause(sandboxId, { apiKey })
  },
  resume: async (sandboxId, timeoutMs) => {
    const sandbox = await Sandbox.connect(sandboxId, { apiKey, timeoutMs })
    return sandboxInfo(await sandbox.getInfo())
  },
  setTimeout: async (sandboxId, timeoutMs) => {
    await Sandbox.setTimeout(sandboxId, timeoutMs, { apiKey })
  },
  kill: async (sandboxId) => {
    await Sandbox.kill(sandboxId, { apiKey })
  },
  list: async (metadata) => {
    const paginator = Sandbox.list({ apiKey, query: { metadata } })
    const sandboxes: E2bSandboxInfo[] = []
    while (paginator.hasNext) sandboxes.push(...(await paginator.nextItems()).map(sandboxInfo))
    return sandboxes
  }
})

const runtimeTemplate = async (
  apiKey: string,
  template: string,
  size: E2bSize,
  version: string
) => {
  const name = sizedTemplateName(template, size) + "-server"
  const tag = "v" + version
  const target = name + ":" + tag
  if (await Template.exists(name, { apiKey })) {
    const tags = await Template.getTags(name, { apiKey })
    if (tags.some((entry) => entry.tag === tag)) return target
  }
  const image = Template()
    .fromTemplate(template)
    .runCmd(linuxImageInstall(version), { user: "root" })
  await Template.build(image, name, { apiKey, ...size, tags: [tag] })
  return target
}

const pauseOnTimeout = { onTimeout: "pause", autoResume: false } as const

const sandboxInfo = (info: SandboxInfo): E2bSandboxInfo => ({
  sandboxId: info.sandboxId,
  state: info.state,
  endAt: info.endAt,
  metadata: info.metadata
})

const withStdinFile = async (
  sandbox: Sandbox,
  script: string,
  stdin: string | undefined
): Promise<string> => {
  const scriptCommand = `sh -c ${shellQuote(script)}`
  if (stdin === undefined) return `${scriptCommand} </dev/null`

  const path = `/tmp/codevisor-stdin-${randomUUID()}`
  await sandbox.files.write(path, stdin, { user: "root" })
  return `${scriptCommand} <${path}; status=$?; rm -f ${path}; exit $status`
}

const runCommand = async (
  sandbox: Sandbox,
  command: string,
  timeoutMs: number
): Promise<ExecResult> => {
  try {
    const result = await sandbox.commands.run(command, { user: "root", timeoutMs })
    return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
  } catch (cause) {
    if (cause instanceof CommandExitError) {
      return { exitCode: cause.exitCode, stdout: cause.stdout, stderr: cause.stderr }
    }
    throw cause
  }
}
