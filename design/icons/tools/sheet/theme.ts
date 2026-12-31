export interface Theme {
  readonly name: string
  readonly surface: string
  readonly panel: string
  readonly selected: string
  readonly card: string
  readonly border: string
  readonly label: string
  readonly body: string
  readonly secondary: string
  readonly placeholder: string
  readonly bubble: string
  readonly accent: string
  readonly rival: string
  readonly pill: string
}

export const light: Theme = {
  name: "Light",
  surface: "ffffff",
  panel: "ecedee",
  selected: "d0d1d2",
  card: "fefefe",
  border: "e0e0e0",
  label: "000000",
  body: "242424",
  secondary: "777777",
  placeholder: "b2b2b2",
  bubble: "eeeeee",
  accent: "087fff",
  rival: "0a62c9",
  pill: "f0f0f0"
}

export const dark: Theme = {
  name: "Dark",
  surface: "20222e",
  panel: "23263c",
  selected: "3f4155",
  card: "3c3e4d",
  border: "444551",
  label: "ffffff",
  body: "e5e5e7",
  secondary: "a3a3ad",
  placeholder: "6e717f",
  bubble: "343749",
  accent: "409cff",
  rival: "7ab8ff",
  pill: "4a4c5c"
}
