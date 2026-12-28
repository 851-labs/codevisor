import {
  makeMachineStatsSampler,
  type CpuTimes,
  type GpuReading,
  type MachineStatsReaders
} from "./machine-stats.js"

export const sampler = (
  cpu: Array<CpuTimes>,
  disk = true,
  gpu: Array<GpuReading | undefined> = []
) => {
  let now = Date.parse("2026-10-20T12:00:00.000Z")
  let tick: (() => void) | undefined
  let cancelled = 0
  let gpuReads = 0
  let gpuRead: Promise<GpuReading | undefined> | undefined
  const intervals: Array<number> = []
  const readers: MachineStatsReaders = {
    cores: () => 8,
    cpuModel: () => "Apple M1 Pro",
    cpuTimes: () => cpu.shift() ?? { idle: 0, total: 0 },
    gpu: () => {
      gpuReads += 1
      gpuRead = Promise.resolve(gpu.shift())
      return gpuRead
    },
    memory: async () => ({ usedBytes: 6, totalBytes: 16 }),
    disk: async () => (disk ? { usedBytes: 200, totalBytes: 500 } : undefined),
    uptimeSeconds: () => 3_600
  }
  const stats = makeMachineStatsSampler({
    readers,
    now: () => now,
    every: (callback, ms) => {
      intervals.push(ms)
      tick = callback
      return () => {
        cancelled += 1
        tick = undefined
      }
    },
    historyLength: 2
  })
  return {
    stats,
    initialGpu: gpuRead,
    advance: (ms: number) => {
      now += ms
      tick?.()
      return gpuRead
    },
    running: () => tick !== undefined,
    cancelled: () => cancelled,
    gpuReads: () => gpuReads,
    intervals
  }
}
