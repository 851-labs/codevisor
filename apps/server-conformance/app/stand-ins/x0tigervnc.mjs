import { after, appear, note, share, untilTold, words } from "./linux-machine.mjs"

appear(process.pid, ["X0tigervnc", ...words])
note("X0tigervnc", { words, display: process.env.DISPLAY })
share(after("-rfbunixpath"), false)
untilTold()
