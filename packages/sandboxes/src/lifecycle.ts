import type { SandboxFieldValues } from "./fields.js"
import {
  SandboxProviderError,
  type CreatedMachine,
  type CreateSpec,
  type ExecResult,
  type ProviderMachineStatus,
  type SandboxProvider,
  type SandboxProviderId
} from "./provider.js"

export interface StoppedSandbox {
  readonly providerMachineId: string
  readonly snapshot?: string
}

export interface StartedSandbox {
  readonly providerMachineId: string
  readonly expiresAt?: string
}

export interface LifecycleExec {
  readonly script: string
  readonly stdin?: string
  readonly timeoutMs?: number
}

export interface SandboxLifecycle {
  readonly provider: SandboxProviderId
  readonly create: (spec: CreateSpec, options: SandboxFieldValues) => Promise<CreatedMachine>
  readonly start: (
    stopped: StoppedSandbox,
    spec: CreateSpec,
    options: SandboxFieldValues,
    reason?: "user" | "cleanup"
  ) => Promise<StartedSandbox>
  readonly stop: (providerMachineId: string) => Promise<StoppedSandbox>
  readonly destroy: (providerMachineId: string) => Promise<void>
  readonly status: (providerMachineId: string) => Promise<ProviderMachineStatus>
  readonly exec: (providerMachineId: string, request: LifecycleExec) => Promise<ExecResult>
}

export const sandboxLifecycle = (provider: SandboxProvider): SandboxLifecycle => {
  const id = provider.definition.id
  return {
    provider: id,
    create: async (spec, options) => {
      const { waitUntilReady, ...created } = await provider.create(spec, options)
      await waitUntilReady?.()
      return created
    },
    start: async (stopped, spec, options, reason) => {
      if (provider.pausing !== undefined)
        return provider.pausing.wake(stopped, spec, options, reason)
      if (provider.resume === undefined) throw cannot(id, "start")
      await provider.resume(stopped.providerMachineId)
      return { providerMachineId: stopped.providerMachineId }
    },
    stop: async (providerMachineId) => {
      if (provider.pausing === undefined) throw cannot(id, "stop")
      return provider.pausing.pause(providerMachineId)
    },
    destroy: (providerMachineId) => provider.destroy(providerMachineId),
    status: (providerMachineId) => provider.status(providerMachineId),
    exec: (providerMachineId, request) => provider.exec(providerMachineId, request)
  }
}

export type LifecycleCall =
  | { readonly method: "create"; readonly spec: CreateSpec; readonly options: SandboxFieldValues }
  | {
      readonly method: "start"
      readonly stopped: StoppedSandbox
      readonly spec: CreateSpec
      readonly options: SandboxFieldValues
    }
  | { readonly method: "stop"; readonly providerMachineId: string }
  | { readonly method: "destroy"; readonly providerMachineId: string }
  | { readonly method: "status"; readonly providerMachineId: string }
  | {
      readonly method: "exec"
      readonly providerMachineId: string
      readonly request: LifecycleExec
    }

export const serveLifecycleCall = async (
  lifecycle: SandboxLifecycle,
  call: LifecycleCall
): Promise<unknown> => {
  if (call.method === "create") return lifecycle.create(call.spec, call.options)
  if (call.method === "start") return lifecycle.start(call.stopped, call.spec, call.options)
  if (call.method === "stop") return lifecycle.stop(call.providerMachineId)
  if (call.method === "status") return lifecycle.status(call.providerMachineId)
  if (call.method === "exec") return lifecycle.exec(call.providerMachineId, call.request)
  await lifecycle.destroy(call.providerMachineId)
  return null
}

const cannot = (provider: SandboxProviderId, verb: string): SandboxProviderError =>
  new SandboxProviderError(provider, `This provider can't ${verb} a sandbox`)
