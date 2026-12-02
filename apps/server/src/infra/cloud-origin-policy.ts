type Environment = Readonly<Record<string, string | undefined>>

export class CloudOriginRefused extends Error {}

export const cloudOriginAllowed = (serverUrl: string, env: Environment): boolean => {
  if (!isDevelopmentServer(env)) return true

  const allowed = originOf(env.CODEVISOR_DEV_CLOUD_URL)
  return allowed !== undefined && originOf(serverUrl) === allowed
}

export const requireAllowedCloudOrigin = (serverUrl: string, env: Environment): void => {
  if (cloudOriginAllowed(serverUrl, env)) return

  throw new CloudOriginRefused(refusalOf(serverUrl, env))
}

export const refusalOf = (serverUrl: string, env: Environment): string => {
  const devCloud = env.CODEVISOR_DEV_CLOUD_URL
  if (devCloud === undefined || devCloud === "")
    return `This development server has no dev cloud configured, so it won't connect to ${serverUrl}.`
  return `This development server only connects to its dev cloud (${devCloud}), not ${serverUrl}.`
}

const isDevelopmentServer = (env: Environment): boolean =>
  env.CODEVISOR_DEV_INSTANCE_ID !== undefined || env.HERDMAN_DEV_INSTANCE_ID !== undefined

const originOf = (url: string | undefined): string | undefined => {
  if (url === undefined || url === "") return undefined
  try {
    return webOrigin(new URL(url))
  } catch {
    return undefined
  }
}

const webOrigin = (url: URL): string | undefined => {
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  return url.origin
}
