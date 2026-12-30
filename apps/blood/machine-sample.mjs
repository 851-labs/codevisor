import { publicSource } from "./conversation-visibility.mjs"
import { plainText } from "./question-fields.mjs"
import { timestamp } from "./records.mjs"

const historySlots = 100
const maxModelBytes = 128
const maxCores = 65_536
const maxDuration = 2_147_483_647
const unknown = -1

export function machineSample(stats, latency) {
  if (!record(stats) || !timestamp(stats.sampledAt)) return undefined
  const sampled = Date.parse(stats.sampledAt)
  if (sampled < 0 || !duration(stats.uptimeSeconds)) return undefined

  const cpu = processor(stats.cpu, sampled, "cpu")
  const memory = usage(stats.memory)
  if (!cpu || !memory) return undefined

  const sample = {
    sampled,
    uptime: Math.floor(stats.uptimeSeconds),
    latency: latencyMs(latency),
    cpu,
    memory
  }
  const gpu = processor(stats.gpu, sampled, "gpu")
  const disk = usage(stats.disk)
  if (gpu) sample.gpu = gpu
  if (disk) sample.disk = disk
  return sample
}

function latencyMs(value) {
  if (!duration(value)) return unknown
  return value < 10 ? Math.round(value * 10) / 10 : Math.round(value)
}

function record(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype &&
    publicSource(value)
  )
}

function duration(value) {
  return Number.isFinite(value) && value >= 0 && value <= maxDuration
}

function usage(value) {
  if (!record(value)) return undefined
  const { usedBytes: used, totalBytes: total } = value
  if (!Number.isSafeInteger(used) || !Number.isSafeInteger(total)) return undefined
  if (total <= 0 || used < 0 || used > total) return undefined
  return { used, total }
}

function coreCount(value, kind) {
  if (value == null && kind === "gpu") return 0
  if (!Number.isInteger(value) || value < 1 || value > maxCores) return undefined
  return value
}

function processor(value, sampled, kind) {
  if (!record(value)) return undefined
  const cores = coreCount(value.cores, kind)
  if (cores === undefined) return undefined

  const percent = validPercent(value.usedPercent) ? value.usedPercent : unknown
  const malformed = value.usedPercent != null && percent === unknown
  if (kind === "gpu" && malformed) return undefined

  const points = readings(value.history, sampled)
  if (!points) return undefined
  const model = modelName(value.model)
  const span = points.length ? points.at(-1).at - points[0].at : 0
  const history = points.map((point) => point.percent)
  return { model, cores, percent, history, ...(span > 0 ? { span } : {}) }
}

function modelName(value) {
  if (typeof value !== "string" || value.length > maxModelBytes) return ""
  const label = value.replace(/ @ (?=\d+(?:\.\d+)?GHz$)/i, " - ")
  return plainText(label, maxModelBytes) ? value : ""
}

function validPercent(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100
}

function readings(history, sampled) {
  if (!Array.isArray(history)) return undefined
  const points = []
  for (const point of history.slice(-historySlots)) {
    if (!record(point) || !timestamp(point.at) || !validPercent(point.usedPercent)) return undefined
    const at = Date.parse(point.at)
    if (at < 0 || at > sampled) return undefined
    points.push({ at, percent: point.usedPercent })
  }
  return points.toSorted((a, b) => a.at - b.at)
}
