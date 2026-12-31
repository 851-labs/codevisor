import { note, untilTold, words } from "./linux-machine.mjs"

const { DISPLAY, XAUTHORITY, XDG_SESSION_TYPE, XDG_RUNTIME_DIR, XDG_CONFIG_DIRS } = process.env
note("session", { words, DISPLAY, XAUTHORITY, XDG_SESSION_TYPE, XDG_RUNTIME_DIR, XDG_CONFIG_DIRS })
untilTold()
