import { type ChildProcess, spawn } from "node:child_process"
import { rm } from "node:fs/promises"
import { join } from "node:path"

import { describeExit, type ExitingProcess, waitForExit } from "./child-processes.ts"
import { makeCommandRunner } from "./commands.ts"
import { resolveContainerEngine } from "./container-engine.ts"
import { developmentAppArguments, terminateExactDevelopmentApp } from "./dev-app.ts"
import { type DevelopmentTarget, parseDevelopmentRunnerArguments } from "./dev-arguments.ts"
import { bootstrapDevelopment, ensureNativeFrameworks } from "./dev-bootstrap.ts"
import { startCloudDevDatabase } from "./dev-cloud-database.ts"
import {
  buildCloudServer,
  prepareCloudSession,
  resolveCloudDevInstance,
  spawnCloudDev
} from "./dev-cloud.ts"
import { prepareDevContainers } from "./dev-containers.ts"
import { describeAppDebugging } from "./dev-debugger.ts"
import {
  devEphemeralEnvironment,
  type EphemeralArtifactsServer,
  serveDevEphemeralArtifacts
} from "./dev-ephemeral.ts"
import { createDevelopmentAppIcon, createDevelopmentBrowserExtensionIcons } from "./dev-icons.ts"
import {
  migrateLegacyDevelopmentState,
  resolveDevelopmentInstance,
  sanitizeAmbientEnvironment
} from "./dev-instance.ts"
import {
  buildIOSDevelopmentApp,
  type IOSDevelopmentTarget,
  launchIOSDevelopmentApp,
  terminateIOSDevelopmentApp
} from "./dev-ios-target.ts"
import {
  ensureDevelopmentDirectories,
  localDevelopmentEnvironment,
  remoteDevelopmentEnvironment
} from "./dev-layout.ts"
import { verifyReusableMacOSApp } from "./dev-macos-reuse.ts"
import { devNetCaPem, devNetEnvironment, launchDevNet, prepareDevNet } from "./dev-net.ts"
import { buildBundledPlugins } from "./dev-plugins.ts"
import { launchDevRemoteServer, type RemoteServerHandle } from "./dev-remote-server.ts"
import { ensureDevServerArchive } from "./dev-server-archive.ts"
import { bloodProgramsFor, devServerCommand } from "./dev-server-command.ts"
import { claimedServerPort, shutdownDevServers, waitForHealth } from "./dev-servers.ts"
import { offerDevelopmentSignIn, type SignInTicketApp } from "./dev-sign-in-ticket.ts"
import { resolveDevelopmentSigning, signLocalDevelopmentApp } from "./dev-signing.ts"
import { resolveDevVmHost } from "./dev-vm-host.ts"
import { type IdentityLookup, requireIOSSimulator } from "./ios-simulator-state.ts"
import { netArtifacts } from "./net-artifact.ts"
import { openOnDemandPort } from "./on-demand-port.ts"
import { runXcodebuild } from "./xcodebuild.ts"

export async function runDevelopmentWorker(
  repoRoot: string,
  cliArguments: ReadonlyArray<string>,
  identity: IdentityLookup
): Promise<void> {
  const simulatorDependencies = { identity }
  const { target, reuseMacOSBuild } = parseDevelopmentRunnerArguments(cliArguments)
  const includesIOS = target === "ios"
  const includesLinux = target === "linux"
  let simulator
  if (includesIOS) simulator = await requireIOSSimulator(repoRoot, simulatorDependencies)
  const signingMode = process.env.CODEVISOR_DEV_SIGNING
  sanitizeAmbientEnvironment(process.env)
  const instance = await resolveDevelopmentInstance(repoRoot, process.env)
  const {
    appBundle,
    appExecutable,
    appName,
    appServerName,
    cloudRemoteName,
    cloudRemotePort,
    dataDirectory,
    derivedDataPath,
    developmentIconColor,
    iOSBundleIdentifier,
    instanceHash,
    instanceName,
    layout,
    macOSBundleIdentifier,
    port,
    urlScheme,
    worktreeName,
    worktreesDirectory,
    wwwPort
  } = instance
  const { capture, run } = makeCommandRunner(repoRoot)
  if (reuseMacOSBuild) {
    await verifyReusableMacOSApp({
      appBundle,
      bundleIdentifier: macOSBundleIdentifier,
      executableName: appName,
      capture,
      run
    })
  }
  const {
    cloudExtraVariables,
    cloudPersistPath,
    cloudPort,
    cloudServerPort,
    hostedMcpPort,
    cloudUrl
  } = await resolveCloudDevInstance({
    environment: process.env,
    instanceHash,
    layout,
    repoRoot
  })
  await migrateLegacyDevelopmentState(instance, repoRoot)

  await ensureDevelopmentDirectories(layout)
  Object.assign(process.env, localDevelopmentEnvironment(layout, process.env))

  console.log(`Codevisor development instance: ${worktreeName}`)
  console.log(`  app:      ${appName}`)
  console.log(`  server:   http://127.0.0.1:${port} (preferred; the next free port if taken)`)
  console.log(`  www:      http://localhost:${wwwPort} (starts when opened)`)
  if (includesLinux)
    console.log(`  viacloud: http://127.0.0.1:${cloudRemotePort}  (${cloudRemoteName})`)
  console.log(`  cloud:    ${cloudUrl}`)
  console.log(`  data:     ${dataDirectory}`)
  console.log(`  worktrees:${worktreesDirectory}`)
  console.log(`  icon:     ${developmentIconColor.hex}`)
  console.log(`  targets:  ${targetSummary(target, simulator?.name)}`)

  await bootstrapDevelopment(repoRoot, { environment: process.env })
  const macOSProject = ["-project", "apps/macos/Codevisor.xcodeproj", "-scheme", "Codevisor"]
  const cloudDatabase = startCloudDevDatabase({ instanceHash, layout, repoRoot })
  const prepareServers = async () => {
    await Promise.all([
      run("bun", ["run", "--cwd", "apps/server", "build"]),
      buildCloudServer(repoRoot),
      buildBundledPlugins(repoRoot, process.env)
    ])
    if (!includesLinux) return undefined
    const { engine, name } = await resolveContainerEngine()
    return prepareDevContainers({
      repoRoot,
      containerRoot: join(layout.tmpRoot, "container"),
      engine,
      engineName: name,
      worktreeHash: instanceHash
    })
  }
  const [containerContext] = await Promise.all([
    prepareServers(),
    ensureNativeFrameworks(repoRoot, { environment: process.env }),
    reuseMacOSBuild
      ? undefined
      : runXcodebuild(repoRoot, "macos", [...macOSProject, "-resolvePackageDependencies"], {
          environment: process.env,
          layout
        })
  ])

  const vmHost = await resolveDevVmHost()
  const net = await prepareDevNet({
    instanceHash,
    netRoot: join(layout.tmpRoot, "net"),
    repoRoot,
    containerContext,
    vmHost,
    artifacts: netArtifacts(repoRoot)
  })
  const ephemeralArchiveRoot = join(layout.tmpRoot, "ephemeral")
  const ephemeralArchive =
    vmHost === undefined
      ? undefined
      : ensureDevServerArchive({
          repoRoot,
          archiveRoot: ephemeralArchiveRoot,
          programs: bloodProgramsFor(repoRoot, process.env)
        }).catch((error) => {
          console.warn(
            `Tart VMs won't get this build's server (${error instanceof Error ? error.message : error}).`
          )
        })
  const database = await cloudDatabase
  const cloud = spawnCloudDev({
    database,
    cloud: {
      cloudExtraVariables,
      cloudPersistPath,
      cloudPort,
      cloudServerPort,
      hostedMcpPort,
      cloudUrl
    },
    net,
    listensBeyondLoopback: containerContext !== undefined || vmHost !== undefined,
    repoRoot,
    worktreeName
  })

  if (!reuseMacOSBuild) {
    const signing = await resolveDevelopmentSigning(capture, signingMode)
    const generatedIconDirectory = await createDevelopmentAppIcon(repoRoot, developmentIconColor)
    try {
      await runXcodebuild(
        repoRoot,
        "macos",
        [
          ...macOSProject,
          "-configuration",
          "Debug",
          `CODEVISOR_DEV_PRODUCT_NAME=${appName}`,
          `CODEVISOR_DEV_DISPLAY_NAME=${appName}`,
          `CODEVISOR_DEV_BUNDLE_IDENTIFIER=${macOSBundleIdentifier}`,
          `CODEVISOR_URL_SCHEME=${urlScheme}`,
          "CODEVISOR_APP_ICON_NAME=AppIconDevGenerated",
          "INFOPLIST_KEY_CFBundleIconFile=AppIconDevGenerated",
          "INFOPLIST_KEY_CFBundleIconName=AppIconDevGenerated",
          ...signing.xcodeArguments,
          "build"
        ],
        { environment: process.env, layout, compilationCache: true }
      )
      if (signing.signLocally) await signLocalDevelopmentApp({ capture, run }, appBundle)
    } finally {
      await rm(generatedIconDirectory, { recursive: true, force: true })
    }
  } else {
    console.log("Reusing the existing signed macOS app; native source changes are not built.")
  }
  let iosTarget: IOSDevelopmentTarget | undefined
  if (includesIOS) {
    iosTarget = await buildIOSDevelopmentApp({
      repoRoot,
      simulatorDependencies,
      layout,
      appDisplayName: appName,
      bundleIdentifier: iOSBundleIdentifier,
      urlScheme,
      developmentIconColor,
      environment: process.env
    })
  }
  const relays = await launchDevNet({
    net,
    repoRoot,
    cloudPort,
    containerized: containerContext !== undefined
  })
  let ephemeralArtifacts: EphemeralArtifactsServer | undefined
  if (vmHost !== undefined && (await ephemeralArchive) !== undefined) {
    ephemeralArtifacts = await serveDevEphemeralArtifacts({
      repoRoot,
      archiveRoot: ephemeralArchiveRoot,
      host: vmHost
    })
    console.log(`  vms:      Tart VMs install this build from ${ephemeralArtifacts.url}`)
  }
  const developmentBrowserIconDirectory = await createDevelopmentBrowserExtensionIcons({
    appName,
    derivedDataPath,
    layout,
    run
  })

  const sharedEnvironment = {
    ...localDevelopmentEnvironment(layout, process.env),
    CODEVISOR_DEV_WORKTREE: worktreeName,
    CODEVISOR_DEV_INSTANCE_ID: instanceName,
    CODEVISOR_DEV_ICON_COLOR: developmentIconColor.hex,
    CODEVISOR_DEV_EXTENSION_ICON_DIR: developmentBrowserIconDirectory,
    CODEVISOR_DEV_PORT: String(port),
    CODEVISOR_DEV_WWW_PORT: String(wwwPort),
    CODEVISOR_DEV_CLOUD_URL: cloudUrl,
    VITE_CODEVISOR_DEV_CLOUD_URL: cloudUrl,
    CODEVISOR_DEV_URL_SCHEME: urlScheme,
    VITE_CODEVISOR_DEV_URL_SCHEME: urlScheme,
    CODEVISOR_DEV_CLOUD_TOKEN: "",
    ...(await devNetEnvironment(net)),
    ...(ephemeralArtifacts === undefined || vmHost === undefined
      ? {}
      : devEphemeralEnvironment({
          artifactsUrl: ephemeralArtifacts.url,
          vmHost,
          cloudPort,
          appBundle
        }))
  }
  const databasePath = join(dataDirectory, "codevisor-server.sqlite")
  const serverPort = () => claimedServerPort(dataDirectory, port)
  const upgradeStatusPath = join(dataDirectory, "data-upgrade.json")
  const cloudReady = await prepareCloudSession({
    cloudProcess: cloud,
    cloudUrl,
    sharedEnvironment
  })
  const offerSignIn = (app: SignInTicketApp, device: string) =>
    cloudReady ? offerDevelopmentSignIn({ root: layout.runtime.signIn, app, device }) : undefined
  const macSignInTicket = await offerSignIn("macos", "mac")

  const serverCommand = devServerCommand(repoRoot, sharedEnvironment)
  const server = spawn(
    serverCommand.program,
    [
      serverCommand.entry,
      "serve",
      "--host",
      "0.0.0.0",
      "--preferred-port",
      String(port),
      "--db",
      databasePath,
      "--auth",
      "token",
      "--kind",
      "local",
      "--name",
      appServerName,
      "--upgrade-status",
      upgradeStatusPath
    ],
    {
      cwd: repoRoot,
      env: {
        ...withoutCloudToken(serverCommand.environment),
        CODEVISOR_NET_PATH_POLICY: "relay-only"
      },
      stdio: "inherit"
    }
  )

  const www = await openOnDemandPort({
    port: wwwPort,
    hosts: ["127.0.0.1", "::1"],
    start: (innerPort) =>
      spawn(
        "node",
        ["node_modules/vite/bin/vite.js", "dev", "--port", String(innerPort), "--strictPort"],
        { cwd: join(repoRoot, "apps/www"), env: sharedEnvironment, stdio: "inherit" }
      )
  })

  let cloudRemoteServer: RemoteServerHandle | undefined
  if (containerContext !== undefined) {
    cloudRemoteServer = await launchDevRemoteServer({
      containerContext,
      repoRoot,
      remoteRootHost: join(layout.tmpRoot, "remote-cloud"),
      serverRoots: layout.remoteCloud,
      port: cloudRemotePort,
      serverName: cloudRemoteName,
      directPath: "disabled",
      environment: {
        ...remoteDevelopmentEnvironment(layout, process.env),
        CODEVISOR_DEV_INSTANCE_ID: `${instanceName}-cloud`,
        CODEVISOR_DEV_CLOUD_URL: cloudUrl,
        CODEVISOR_DEV_CLOUD_TOKEN: sharedEnvironment.CODEVISOR_DEV_CLOUD_TOKEN,
        CODEVISOR_NET_PATH_POLICY: "relay-only",
        ...(await devNetEnvironment(net, { inline: true }))
      }
    })
  }

  let app: ChildProcess | undefined
  let stopping = false

  const stop = async (exitCode = 0) => {
    if (stopping) return
    stopping = true
    await attemptStep("quit the macOS app", () => terminateExactDevelopmentApp(appExecutable))
    await attemptStep("quit the iOS app", () => terminateIOSDevelopmentApp(iosTarget))
    app?.kill("SIGTERM")
    www.stop()
    cloud.kill("SIGTERM")
    for (const relay of relays) relay.kill("SIGTERM")
    ephemeralArtifacts?.server.close()

    await shutdownDevServers([
      [serverPort(), server],
      ...(cloudRemoteServer === undefined ? [] : [[cloudRemotePort, cloudRemoteServer] as const])
    ])
    await attemptStep("stop the cloud dev database", () => database?.stop())
    process.exitCode = exitCode
  }

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => void stop(0))
  }

  const watchServerExit = (child: ExitingProcess, label: string) =>
    waitForExit(child).then(async (result) => {
      if (!stopping) {
        console.error(`${label} exited unexpectedly (${describeExit(result)}).`)
        await stop(result.code ?? 1)
      }
    })
  const serverExit = Promise.all([
    watchServerExit(server, "Codevisor server"),
    ...(cloudRemoteServer === undefined
      ? []
      : [watchServerExit(cloudRemoteServer, "Codevisor dev cloud server")])
  ])

  void cloud.exited.then((result) => {
    if (!stopping) {
      console.error(`cloud dev server exited unexpectedly (${describeExit(result)}).`)
    }
  })

  try {
    await waitForHealth(serverPort, server)
    console.log(`Codevisor dev server is listening on http://127.0.0.1:${serverPort()}`)
    if (cloudRemoteServer !== undefined) {
      await waitForHealth(cloudRemotePort, cloudRemoteServer, 2400)
      console.log(`\n${cloudRemoteName} is running in its Linux container.\n`)
    }
    const launchEnvironment = Object.entries({
      ...withoutCloudToken(sharedEnvironment),
      CODEVISOR_DEV_SIGN_IN_TICKET: macSignInTicket,
      CODEVISOR_SERVER_ENTRYPOINT: serverCommand.entry
    }).filter(
      ([key, value]) =>
        value !== undefined &&
        (key === "TMPDIR" ||
          key.startsWith("CODEVISOR_") ||
          key.startsWith("HERDMAN_") ||
          key.startsWith("GHOSTTY_"))
    )
    const openArguments = [
      "-n",
      "-W",
      ...launchEnvironment.flatMap(([key, value]) => ["--env", `${key}=${value}`]),
      appBundle,
      "--args",
      ...developmentAppArguments
    ]
    app = spawn("/usr/bin/open", openArguments, {
      cwd: repoRoot,
      env: process.env,
      stdio: "inherit"
    })
    if (iosTarget !== undefined) {
      await launchIOSDevelopmentApp({
        repoRoot,
        simulatorDependencies,
        target: iosTarget,
        environment: process.env,
        worktreeName,
        instanceName,
        developmentIconColor,
        cloudURL: cloudUrl,
        netCaPem: await devNetCaPem(net),
        signInTicket: await offerSignIn("ios", iosTarget.simulator.udid)
      })
    }
    console.log(`\nCodevisor dev is ready: ${targetSummary(target, iosTarget?.simulator.name)}.`)
    console.log("Press Ctrl+C to stop the apps and their development services.\n")
    console.log(await describeAppDebugging(appExecutable))
    const result = await waitForExit(app)
    if (!stopping) await stop(result.code ?? 0)
    await serverExit
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    await stop(1)
  }
}

async function attemptStep(step: string, action: () => unknown): Promise<void> {
  try {
    await action()
  } catch (error) {
    console.error(`Could not ${step} (${error instanceof Error ? error.message : String(error)}).`)
  }
}

function targetSummary(target: DevelopmentTarget, simulatorName: string | undefined): string {
  if (target === "ios") return `macOS app + iOS app on ${simulatorName ?? "the worktree simulator"}`
  if (target === "linux") return "macOS app + Dev Cloud in a Linux container"
  return "macOS app"
}

function withoutCloudToken(
  environment: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> {
  const copy = { ...environment }
  delete copy.CODEVISOR_DEV_CLOUD_TOKEN
  return copy
}
