import {
  numberField,
  numberValue,
  optionalString,
  secretField,
  stringValue,
  textField,
  type SandboxFieldValues
} from "./fields.js"
import { pauseAfterField, pauseAfterMs } from "./pausing.js"
import type {
  SandboxAdapter,
  SandboxProvider,
  SandboxProviderDefinition,
  ProviderMachineState,
  CreateSpec
} from "./provider.js"
import {
  runpodApi,
  RunpodError,
  type RunpodApi,
  type RunpodGpu,
  type RunpodPod
} from "./runpod-api.js"
import { runpodExec } from "./runpod-exec.js"

const defaultGpu = "NVIDIA GeForce RTX 4090"
const defaultImage = "runpod/pytorch:1.0.2-cu1281-torch280-ubuntu2404"
const anyLocation = "any"
const defaultVolume = 50
const leaseMs = 60 * 60 * 1000
const bootTimeoutMs = 15 * 60 * 1000
const pollMs = 3000

export const RUNPOD_DEFINITION: SandboxProviderDefinition = {
  id: "runpod",
  displayName: "Runpod",
  sandboxNoun: "Runpod sandbox",
  platform: "linux",
  tested: true,
  setupInstructions:
    "In Runpod Credentials, allow read and write access to Pods and read access to Catalog. Your role also needs Terminal access.",
  accountFields: [
    secretField("apiKey", "API key", { required: true, placeholder: "Paste API key" })
  ],
  profileFields: [
    textField("gpu", "GPU model", {
      default: defaultGpu,
      required: true
    }),
    numberField("gpuCount", "GPU count", {
      default: 1,
      min: 1,
      max: 8,
      steps: [1, 2, 3, 4, 5, 6, 7, 8]
    }),
    textField("dataCenter", "Data center", {
      section: "advanced",
      default: anyLocation
    }),
    numberField("volumeGB", "Persistent storage", {
      section: "lifecycle",
      default: defaultVolume,
      min: 10,
      max: 1000,
      steps: [10, 20, 50, 100, 200, 500, 1000],
      unit: "GB",
      description:
        "Pausing keeps only /workspace, including your home folder. Storage charges continue until you delete the Pod."
    }),
    textField("templateId", "Template ID", {
      section: "advanced",
      description:
        "A template replaces the image. Codevisor controls startup and closes public ports."
    }),
    textField("image", "Image", {
      section: "advanced",
      default: defaultImage,
      replacedBy: "templateId",
      description: "Use a trusted Debian or Ubuntu image with NVIDIA support that runs as root."
    }),
    {
      ...pauseAfterField({ never: "default" }),
      description: "With Never, GPU charges continue until you pause or delete the Pod."
    }
  ]
}

const client = (account: SandboxFieldValues) => runpodApi(stringValue(account, "apiKey"))

export const runpodAdapter: SandboxAdapter = {
  definition: RUNPOD_DEFINITION,
  verify: async (account) => {
    const api = client(account)
    await api.verify()
    await api.gpus(1)
    return {}
  },
  accountChoices: async (account) => choices(await client(account).gpus(1)),
  connect: (account) => providerFor(client(account))
}

const choices = (gpus: readonly RunpodGpu[]) => {
  const locations = new Set(gpus.flatMap((g) => g.dataCenters?.map((center) => center.id) ?? []))
  return {
    gpu: gpus.map((g) => ({
      value: g.id,
      label: `${g.name} · ${g.memory} GB`,
      hourlyRateUSD: g.price.secure
    })),
    dataCenter: [
      { value: anyLocation, label: "Any available" },
      ...Array.from(locations)
        .toSorted()
        .map((value) => ({ value, label: value }))
    ]
  }
}

const providerFor = (api: RunpodApi): SandboxProvider => ({
  definition: RUNPOD_DEFINITION,
  provisionStages: ["create"],
  streamsOutput: false,
  ephemeralInstallDir: "/opt/codevisor/server",
  capacity: (options) => unavailable(api, options),
  create: async (spec, options) => {
    const reason = await unavailable(api, options)
    if (reason) throw new RunpodError(reason)
    const expiresAt = lease(options)
    const providerMachineId = await api.create(configuration(spec, options, expiresAt))
    return {
      providerMachineId,
      platform: "linux",
      ...(expiresAt ? { expiresAt } : {}),
      waitUntilReady: () => prepare(api, providerMachineId)
    }
  },
  exec: (id, request) => runpodExec(api, id, request),
  status: async (id) => {
    const pod = await api.info(id)
    return { state: state(pod), ...(pod?.stopAt ? { expiresAt: pod.stopAt } : {}) }
  },
  list: async (owner) =>
    (await api.list()).flatMap((pod) => {
      const machine = pod.env?.CODEVISOR_MACHINE
      if (!machine || pod.env?.CODEVISOR_OWNER !== owner || state(pod) === "gone") return []
      return [{ providerMachineId: pod.id, tags: { owner, machine } }]
    }),
  destroy: api.destroy,
  pausing: {
    pause: async (id) => {
      const current = state(await api.info(id))
      if (current === "gone") throw missing()
      if (current !== "stopped") await api.action(id, "stop")
      return { providerMachineId: id }
    },
    wake: async ({ providerMachineId: id }, _spec, options) => {
      const pod = await api.info(id)
      const current = state(pod)
      if (current === "gone") throw missing()
      const expiresAt = lease(options)
      if (current === "stopped") await api.action(id, "start", expiresAt)
      else if (expiresAt || pod?.stopAt) await api.setStopAt(id, expiresAt ?? null)
      try {
        await prepare(api, id)
        return { providerMachineId: id, ...(expiresAt ? { expiresAt } : {}) }
      } catch (cause) {
        if (current === "stopped") await api.action(id, "stop").catch(() => undefined)
        throw cause
      }
    },
    keepAlive: async (id, until) => {
      const stopAt = new Date(until).toISOString()
      await api.setStopAt(id, stopAt)
      return stopAt
    },
    clearAutoStop: (id) => api.setStopAt(id, null),
    busy: async (id) => {
      const result = await api.command(id, [
        "nvidia-smi",
        "--query-compute-apps=pid",
        "--format=csv,noheader,nounits"
      ])
      return result.stdout.trim() !== ""
    }
  }
})

const lease = (options: SandboxFieldValues) =>
  pauseAfterMs(options) === undefined ? undefined : new Date(Date.now() + leaseMs).toISOString()
const missing = () => new RunpodError("Runpod no longer has this Pod.")

const state = (pod: RunpodPod | undefined): ProviderMachineState => {
  if (!pod || pod.status === "TERMINATED") return "gone"
  if (pod.status === "RUNNING") return "running"
  if (pod.status === "EXITED" || pod.status === "ERROR") return "stopped"
  return "starting"
}

const gpuFor = (options: SandboxFieldValues) => optionalString(options, "gpu") ?? defaultGpu
const locationFor = (options: SandboxFieldValues) =>
  optionalString(options, "dataCenter") ?? anyLocation

const unavailable = async (api: RunpodApi, options: SandboxFieldValues) => {
  const count = numberValue(options, "gpuCount", 1)
  const gpu = (await api.gpus(count)).find((g) => g.id === gpuFor(options))
  if (!gpu) return "Choose a GPU offered by Runpod Secure Cloud"
  if (count > gpu.maxCount.secure)
    return `Runpod offers up to ${gpu.maxCount.secure} GPUs of this type per Pod`
  const location = locationFor(options)
  if (gpu.availability === "NONE") return `Runpod has no capacity for ${count} × ${gpu.name}`
  if (location === anyLocation) return undefined
  const center = gpu.dataCenters?.find((candidate) => candidate.id === location)
  if (!center || center.availability === "NONE")
    return `Runpod has no capacity for ${count} × ${gpu.name} in ${location}`
  return undefined
}

const configuration = (spec: CreateSpec, options: SandboxFieldValues, stopAt?: string) => {
  const templateId = optionalString(options, "templateId")
  const image = optionalString(options, "image") ?? defaultImage
  const location = locationFor(options)
  return {
    name: spec.name,
    cloud: "SECURE",
    ...(stopAt ? { stopAt } : {}),
    ...(templateId ? { templateId } : { image }),
    gpu: { id: gpuFor(options), count: numberValue(options, "gpuCount", 1) },
    ...(location === anyLocation ? {} : { dataCenterIds: [location] }),
    disk: 40,
    mounts: {
      persistent: { path: "/workspace", size: numberValue(options, "volumeGB", defaultVolume) }
    },
    entrypoint: ["/bin/sh", "-c"],
    cmd: ["exec sleep infinity"],
    ports: [],
    startSsh: false,
    startJupyter: false,
    env: { CODEVISOR_OWNER: spec.tags.owner, CODEVISOR_MACHINE: spec.tags.machine }
  }
}

const prepare = async (api: RunpodApi, id: string) => {
  const deadline = Date.now() + bootTimeoutMs
  while (Date.now() < deadline) {
    const pod = await api.info(id)
    if (!pod) throw missing()
    if (state(pod) === "stopped")
      throw new RunpodError(
        "Runpod stopped the Pod during startup. Check GPU availability and the image in Runpod."
      )
    if (state(pod) === "running" && (await ready(api, id))) {
      const result = await runpodExec(api, id, { script: setup })
      if (result.exitCode !== 0)
        throw new RunpodError(
          "Runpod setup failed. Check GPU access and use a Debian or Ubuntu image running as root."
        )
      return
    }
    await new Promise<void>((resolve) => setTimeout(resolve, pollMs))
  }
  throw new RunpodError("Runpod timed out waiting for the Pod and terminal to start.")
}

const ready = async (api: RunpodApi, id: string) => {
  try {
    await api.command(id, ["sh", "-c", "true"])
    return true
  } catch (cause) {
    if (cause instanceof RunpodError && (cause.status === 409 || cause.status === 503)) return false
    throw cause
  }
}

const setup = `set -eu
[ "$(id -u)" = 0 ]
nvidia-smi -L | grep -q GPU
export DEBIAN_FRONTEND=noninteractive
if ! (command -v curl && command -v git && command -v sudo && command -v runuser && command -v useradd && command -v ps); then
  apt-get update -qq
  apt-get install -y --no-install-recommends ca-certificates curl git sudo util-linux passwd procps
fi
home=/workspace/codevisor
if ! id codevisor >/dev/null 2>&1; then
  useradd --home-dir "$home" --no-create-home --shell /bin/bash codevisor
fi
[ "$(getent passwd codevisor | cut -d: -f6)" = "$home" ]
runuser -u codevisor -- mkdir -p -m 700 "$home"
runuser -u codevisor -- test -w "$home"
install -d -m 755 -o codevisor /opt/codevisor
printf '%s\\n' 'codevisor ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/codevisor
chmod 440 /etc/sudoers.d/codevisor`
