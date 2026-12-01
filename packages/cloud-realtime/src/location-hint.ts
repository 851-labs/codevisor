export type HubLocationHint =
  | "wnam"
  | "enam"
  | "sam"
  | "weur"
  | "eeur"
  | "apac"
  | "apac-ne"
  | "apac-se"
  | "oc"
  | "afr"
  | "me"

export interface RequestGeo {
  readonly continent?: string | undefined
  readonly latitude?: string | undefined
  readonly longitude?: string | undefined
}

export const hubLocationHint = (geo: RequestGeo | undefined): HubLocationHint | undefined => {
  const longitude = Number(geo?.longitude)
  const latitude = Number(geo?.latitude)
  switch (geo?.continent) {
    case "NA":
      return Number.isFinite(longitude) && longitude < -100 ? "wnam" : "enam"
    case "SA":
      return "sam"
    case "EU":
      return Number.isFinite(longitude) && longitude > 20 ? "eeur" : "weur"
    case "AS":
      return asiaHint(latitude, longitude)
    case "OC":
      return "oc"
    case "AF":
      return "afr"
    default:
      return undefined
  }
}

export const isHubLocationHint = (value: unknown): value is HubLocationHint =>
  typeof value === "string" && hints.has(value)

const asiaHint = (latitude: number, longitude: number): HubLocationHint => {
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return "apac"
  if (longitude < 63) return "me"
  return latitude >= 27 && longitude >= 100 ? "apac-ne" : "apac-se"
}

const hints: ReadonlySet<string> = new Set([
  "wnam",
  "enam",
  "sam",
  "weur",
  "eeur",
  "apac",
  "apac-ne",
  "apac-se",
  "oc",
  "afr",
  "me"
])
