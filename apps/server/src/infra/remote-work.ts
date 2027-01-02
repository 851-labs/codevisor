import { join } from "node:path"

import type { FileService, MirrorStore } from "@codevisor/files"
import { makeBackgroundWork, type BackgroundWork } from "@codevisor/processes/background-work"
import { commandShell } from "@codevisor/processes/commands"

import type { LaunchEnvironment } from "../desktop/desktop-environment.js"
import { makeExecTasks, type ExecTasks } from "./exec-tasks.js"
import { fleetMirrorTransport, type MirrorTransportSelf } from "./fleet-mirror-transport.js"
import type { MachineLink } from "./machine-link.js"
import { machineMirrorStore } from "./machine-mirror-store.js"
import { makeOrphanSweep, type OrphanSweep } from "./orphan-sweep.js"
import { makeRemoteExecTasks, type RemoteExecTasks } from "./remote-exec-tasks.js"
import { makeWorkspaceMirrors, type WorkspaceMirrors } from "./workspace-mirrors.js"

export interface RemoteWorkServices {
  readonly execTasks: ExecTasks
  readonly backgroundWork: BackgroundWork
  readonly remoteExecTasks: RemoteExecTasks
  readonly mirrors: MirrorStore
  readonly workspaceMirrors: WorkspaceMirrors
  readonly orphanSweep: OrphanSweep
}

export const makeRemoteWorkServices = (
  dataDir: string,
  link: Pick<MachineLink, "invoke" | "isGone">,
  launchEnvironment: LaunchEnvironment,
  self: MirrorTransportSelf,
  files: FileService
): RemoteWorkServices => {
  const execTasks = makeExecTasks({
    directory: join(dataDir, "exec-tasks"),
    shell: commandShell(process.env),
    env: () => launchEnvironment(process.env)
  })
  const remoteExecTasks = makeRemoteExecTasks({ self, link, local: execTasks })
  const mirrors = machineMirrorStore(files, join(dataDir, "mirrors"))
  const workspaceMirrors = makeWorkspaceMirrors({
    directory: dataDir,
    files,
    transport: fleetMirrorTransport(link, self)
  })
  const orphanSweep = makeOrphanSweep({
    isGone: link.isGone,
    mirrors,
    execTasks,
    remoteExecTasks,
    workspaceMirrors
  })
  const backgroundWork = makeBackgroundWork()
  return { execTasks, backgroundWork, remoteExecTasks, mirrors, workspaceMirrors, orphanSweep }
}
