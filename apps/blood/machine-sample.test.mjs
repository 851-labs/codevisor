import assert from "node:assert/strict"
import { test } from "node:test"

import { machineSample } from "./machine-sample.mjs"

const sampledAt = "2026-10-20T12:00:09.125Z"
const sampled = Date.UTC(2026, 9, 20, 12, 0, 9, 125)
const gib = 1024 ** 3
const startup = {
  sampledAt,
  uptimeSeconds: 3600,
  cpu: { cores: 8, history: [] },
  memory: { usedBytes: 6 * gib, totalBytes: 16 * gib }
}

function reading(secondsAgo, usedPercent) {
  return { at: new Date(sampled - secondsAgo * 1000).toISOString(), usedPercent }
}

test("Mac stats expose only the inspector metrics and keep independent CPU and GPU histories", () => {
  const stats = {
    ...startup,
    hostname: "private-host",
    machineId: "private-id",
    latency: 999,
    cpu: {
      model: "Apple M1 Pro",
      cores: 8,
      usedPercent: 47.25,
      history: [reading(6, 0), reading(3, 100), { ...reading(0, 47.25), pid: 23 }],
      serial: "private-serial"
    },
    gpu: {
      model: "Apple M1 Pro",
      cores: 16,
      usedPercent: 37,
      history: [reading(9, 14), reading(6, 17), reading(0, 37)],
      deviceId: "private-device"
    },
    memory: { ...startup.memory, processes: ["private-process"] },
    disk: { usedBytes: 200 * gib, totalBytes: 500 * gib, path: "/Users/private" }
  }

  assert.deepEqual(machineSample(stats, 12.5), {
    sampled,
    uptime: 3600,
    latency: 13,
    cpu: { model: "Apple M1 Pro", cores: 8, percent: 47.25, history: [0, 100, 47.25], span: 6000 },
    gpu: { model: "Apple M1 Pro", cores: 16, percent: 37, history: [14, 17, 37], span: 9000 },
    memory: { used: 6 * gib, total: 16 * gib },
    disk: { used: 200 * gib, total: 500 * gib }
  })
})

test("Linux preserves the CPU clock label and NVIDIA readings without a core count or disk", () => {
  const stats = {
    ...startup,
    cpu: {
      model: "Intel(R) Xeon(R) CPU E5-2670 v3 @ 2.30GHz",
      cores: 24,
      usedPercent: 0,
      history: [reading(3, 15.75), reading(0, 0)]
    },
    gpu: { model: "NVIDIA GeForce RTX 4090", usedPercent: 42, history: [reading(0, 42)] },
    memory: { usedBytes: 10_000 * 1024, totalBytes: 16_000 * 1024 }
  }

  assert.deepEqual(machineSample(stats, 0.4), {
    sampled,
    uptime: 3600,
    latency: 0.4,
    cpu: { model: stats.cpu.model, cores: 24, percent: 0, history: [15.75, 0], span: 3000 },
    gpu: { model: "NVIDIA GeForce RTX 4090", cores: 0, percent: 42, history: [42] },
    memory: { used: 10_240_000, total: 16_384_000 }
  })
})

test("startup represents measuring separately from zero without inventing optional rows", () => {
  assert.deepEqual(machineSample(startup), {
    sampled,
    uptime: 3600,
    latency: -1,
    cpu: { model: "", cores: 8, percent: -1, history: [] },
    memory: { used: 6 * gib, total: 16 * gib }
  })
})

test("uses UTC milliseconds and floors uptime across minute and day boundaries", () => {
  const stats = { ...startup, sampledAt: "2026-10-20T05:00:09-07:00" }
  for (const [seconds, uptime] of [
    [0, 0],
    [59.999, 59],
    [60, 60],
    [86_399.99, 86_399],
    [172_800.9, 172_800]
  ]) {
    const sample = machineSample({ ...stats, uptimeSeconds: seconds }, 1.49)
    assert.equal(sample.sampled, sampled - 125)
    assert.equal(sample.uptime, uptime)
    assert.equal(sample.latency, 1.5)
  }
})

test("invalid uptime invalidates the sample while unavailable latency only hides latency", () => {
  for (const value of [undefined, null, "3", -0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.equal(machineSample({ ...startup, uptimeSeconds: value }), undefined)
    assert.equal(machineSample(startup, value).latency, -1)
  }
})

test("orders delayed GPU readings by instant without filling gaps or deriving current load", () => {
  const history = Object.freeze([
    reading(0, 20),
    { at: "2026-10-20T13:57:00+02:00", usedPercent: 90 },
    reading(3, 15)
  ])
  const gpu = Object.freeze({ history })
  const sample = machineSample({ ...startup, gpu })
  assert.deepEqual(sample.gpu, {
    model: "",
    cores: 0,
    percent: -1,
    history: [90, 15, 20],
    span: 189125
  })
})

test("retains the last 100 chart slots without padding or appending current load", () => {
  const history = Array.from({ length: 101 }, (_, index) => reading((100 - index) * 3, index))
  const cpu = { cores: 4, usedPercent: 100, history }
  const sample = machineSample({ ...startup, cpu })
  assert.deepEqual(
    sample.cpu.history,
    Array.from({ length: 100 }, (_, index) => index + 1)
  )
})

test("rejects malformed roots, invalid calendar days and ambiguous timestamps", () => {
  for (const value of [null, undefined, [], {}, "stats", Object.create(startup)]) {
    assert.equal(machineSample(value), undefined)
  }
  for (const value of [sampled, undefined, "2026-02-30T12:00:00Z", "2026-10-20T12:00:00"]) {
    assert.equal(machineSample({ ...startup, sampledAt: value }), undefined)
  }
})

test("bad byte counts reject required memory but omit only an invalid disk", () => {
  assert.equal(machineSample({ ...startup, memory: undefined }), undefined)
  for (const [usedBytes, totalBytes] of [
    [0, 0],
    [2, 1],
    [-1, 1],
    [0.5, 1],
    ["0", 1],
    [0, Infinity],
    [0, Number.MAX_SAFE_INTEGER + 1]
  ]) {
    const usage = { usedBytes, totalBytes }
    assert.equal(machineSample({ ...startup, memory: usage }), undefined)
    assert.deepEqual(machineSample({ ...startup, disk: usage }), machineSample(startup))
  }
})

test("invalid processors reject required CPU but omit only an invalid GPU", () => {
  assert.equal(machineSample({ ...startup, cpu: { history: [] } }), undefined)
  for (const processor of [
    undefined,
    null,
    [],
    { cores: 1 },
    ...[0, -1, 1.5, "8", 1_000_000].map((cores) => ({ cores, history: [] })),
    ...[
      null,
      { at: "invalid", usedPercent: 25 },
      reading(-1, 0),
      reading(0, NaN),
      reading(0, 101)
    ].map((point) => ({
      cores: 1,
      history: [point]
    }))
  ]) {
    assert.equal(machineSample({ ...startup, cpu: processor }), undefined)
    assert.deepEqual(machineSample({ ...startup, gpu: processor }), machineSample(startup))
  }
})

test("unsafe labels and unbounded percentages never enter the public metrics", () => {
  for (const model of [
    "/Users/person",
    "user@example.com",
    "10.0.0.1",
    "Bearer abc",
    "A".repeat(129),
    "CPU\nname",
    { name: "CPU" }
  ]) {
    const cpu = { ...startup.cpu, model }
    assert.equal(machineSample({ ...startup, cpu }).cpu.model, "")
  }
  for (const usedPercent of ["10", -4, 101, Infinity, NaN]) {
    const cpu = { ...startup.cpu, usedPercent }
    const sample = machineSample({ ...startup, cpu, gpu: cpu })
    assert.equal(sample.cpu.percent, -1)
    assert.equal(Object.hasOwn(sample, "gpu"), false)
  }
})
