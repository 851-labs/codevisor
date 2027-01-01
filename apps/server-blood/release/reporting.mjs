export function reportingChannel(build, env) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    ![
      "build-server-linux-x64",
      "build-server-linux-arm64",
      "build-server-macos-x64",
      "build-server-windows-x64",
      "build"
    ].includes(env.GITHUB_JOB) ||
    build.version !== (env.VERSION ?? env.CODEVISOR_VERSION) ||
    env.GITHUB_WORKFLOW_REF !== "851-labs/codevisor/.github/workflows/build.yml@refs/heads/main" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? "") ||
    build.sourceRevision !== env.GITHUB_SHA ||
    !Number.isSafeInteger(build.buildNumber) ||
    build.buildNumber < 1 ||
    String(build.buildNumber) !== env.CODEVISOR_BUILD_NUMBER ||
    !/^\d+\.\d+\.\d+$/.test(build.version)
  )
    return undefined
  return "alpha"
}
