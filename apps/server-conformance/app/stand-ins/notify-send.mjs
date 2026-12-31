import { note, words } from "./linux-machine.mjs"

note("notify-send", { words, display: process.env.DISPLAY })
