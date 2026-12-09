export const CODEVISOR_NAME = "Codevisor"

export const CODEVISOR_LINKS = {
  website: "https://codevisor.dev",
  documentation: "https://codevisor.dev/docs",
  privacyPolicy: "https://codevisor.dev/privacy",
  termsOfService: "https://codevisor.dev/terms"
} as const

export const CODEVISOR_ICON_SIZES = [32, 64, 128, 256] as const
export type CodevisorIconSize = (typeof CODEVISOR_ICON_SIZES)[number]

export const codevisorIconPath = (size: CodevisorIconSize): string => `/icons/codevisor-${size}.png`

export interface CodevisorIcon {
  readonly src: string
  readonly mimeType: "image/png"
  readonly sizes: ReadonlyArray<string>
}

export const codevisorIcons = (publicBaseUrl: string): ReadonlyArray<CodevisorIcon> =>
  CODEVISOR_ICON_SIZES.map((size) => ({
    src: `${publicBaseUrl}${codevisorIconPath(size)}`,
    mimeType: "image/png",
    sizes: [`${size}x${size}`]
  }))
