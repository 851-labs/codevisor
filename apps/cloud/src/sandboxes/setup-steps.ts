import type { SandboxSetupStage } from "@codevisor/api"

import { isoNow, type ManagerDeps, type RecordWriter } from "./manager-deps.js"

export interface Stepper {
  readonly begin: (stage: SandboxSetupStage) => Promise<void>
  readonly end: (stage: SandboxSetupStage) => Promise<void>
  readonly through: (stage: SandboxSetupStage) => Promise<void>
}

export const stepper = (deps: ManagerDeps, record: RecordWriter): Stepper => {
  const planned = (stage: SandboxSetupStage) => record.current().plan?.includes(stage) === true
  const begin = async (stage: SandboxSetupStage) => {
    if (!planned(stage)) return
    const steps = record.current().steps ?? []
    if (steps.some((step) => step.stage === stage)) return
    await record.update({ steps: [...steps, { stage, startedAt: isoNow(deps) }] })
  }
  const end = async (stage: SandboxSetupStage) => {
    if (!planned(stage)) return
    const existing = record.current().steps ?? []
    if (existing.some((step) => step.stage === stage && step.endedAt)) return
    const steps = existing.map((step) =>
      step.stage === stage ? { ...step, endedAt: isoNow(deps) } : step
    )
    await record.update({ steps })
  }
  return {
    begin,
    end,
    through: async (stage) => {
      await begin(stage)
      await end(stage)
    }
  }
}
