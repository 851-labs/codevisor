import { makeMachineStatsSampler as makeSampler } from "@codevisor/machine-routes"
import { readWindowsGpu } from "@codevisor/processes"

export type { MachineStatsSampler } from "@codevisor/machine-routes"

export const makeMachineStatsSampler = () => makeSampler({ readWindowsGpu })
