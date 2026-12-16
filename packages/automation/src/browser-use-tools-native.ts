import type { Tool } from "@modelcontextprotocol/server"

import { objectSchema, tablessTool, targetProperties, tool } from "./browser-use-tool-schema.js"

export const browserUseNativeTools: ReadonlyArray<Tool> = [
  tool(
    "js",
    "Run a persistent browser JavaScript cell. The browser binding, tab handles, locators and top-level variables survive calls. Use browser.write(value) to emit results; browser.documentation() describes the API.",
    objectSchema({ code: { type: "string" } }, ["code"])
  ),
  tool("reset", "Reset browser JavaScript bindings without closing tabs."),
  tool(
    "nameSession",
    "Name this browser session; agent-created Chrome tabs are grouped under this name.",
    objectSchema({ name: { type: "string" } }, ["name"])
  ),
  tablessTool(
    "status",
    "Show which browsers are available right now and whether the user can see each: managed (headless, never visible), builtin (this chat's browser pane in the Codevisor Mac app: host names the Mac and window calls go to, macs lists what each connected Mac app answered) and extension (Chrome on this machine, which is the user's only when they're at this computer: connected, installed but not connected, or not installed). Also reports the browser selected for this chat. Checks each Mac app live, taking up to 5 seconds when one doesn't answer; never prompts."
  ),
  tablessTool(
    "use_backend",
    "Pick the browser for this chat; it stays selected until you pick another. There is no default: browser calls fail until you pick one. managed: headless Chromium with no window, the user cannot see it; use it for background work they don't need to watch. builtin: this chat's browser pane in the Codevisor window that shows the chat, which the user can watch and use; use it when they should watch, take over, or log in. builtin never falls back to another browser: its calls fail with the reason when no Mac app can open this chat. Returns the same report as status, so confirm where calls will run. extension: Chrome on this machine, signed in to the accounts of whoever uses it; use it when the task needs the user's existing sessions. Each computer's Chrome is reachable only through its own machine, so for the computer the user is at, call this tool on the machine named by (await machines.current.clients.origin())?.runsOn, and ask which computer when there's no runsOn.",
    objectSchema({ backend: { type: "string", enum: ["managed", "builtin", "extension"] } }, [
      "backend"
    ])
  ),
  tablessTool(
    "request_extension_install",
    'Show the user a card in the chat composer to add the Codevisor extension to Chrome on this machine, then wait until they finish or dismiss it (up to 10 minutes, or the execute timeout if shorter, so run it with timeout_ms 600000). Call it only when the task needs the user\'s own Chrome and browser.status reports the extension as not_installed or not connected. Returns { outcome: "installed" | "dismissed" | "timeout" }; on installed, extension becomes this chat\'s browser. The user may take a few minutes: keep waiting until the call returns, even if your environment moves it to the background, and don\'t end your response while it is pending, because that cancels the card.'
  ),
  tool(
    "tabs",
    "List, create, close, or select a browser tab. Use action new to open a URL that is not already open, and action close on each tab you opened once you're done with it; use openTabs and claimTab only to take over a specifically matched existing tab. scope session lists only tabs this session created, claimed, or kept at an earlier finalize, with their origin.",
    objectSchema(
      {
        action: { type: "string", enum: ["list", "new", "close", "select"] },
        id: { type: "string" },
        index: { type: "number", minimum: 0 },
        url: { type: "string" },
        scope: { type: "string", enum: ["all", "session"] }
      },
      ["action"]
    )
  ),
  tool(
    "openTabs",
    "Native-style alias that lists open tabs without claiming one. Use claimTab before inspecting or acting on a user-browser tab."
  ),
  tool(
    "claimTab",
    "Native-style alias that claims one tab returned by openTabs for this session.",
    objectSchema({
      id: { type: "string" },
      index: { type: "number", minimum: 0 },
      title: { type: "string" },
      url: { type: "string" }
    })
  ),
  tablessTool(
    "user.closeTab",
    "Close a specific user tab only when the user asks. Pass its current id, title and URL from openTabs. Never use this for cleanup.",
    objectSchema({ id: { type: "string" }, title: { type: "string" }, url: { type: "string" } }, [
      "id",
      "title",
      "url"
    ])
  ),
  tool(
    "finalizeTabs",
    "Close every tab this session opened except those listed in keepIds or marked with markTab; claimed user tabs are released without closing. The last handoff tab comes to the front of the user's browser.",
    objectSchema({
      close: { type: "boolean" },
      native: { type: "boolean" },
      keepIds: { type: "array", items: { type: "string" } }
    })
  ),
  tool(
    "markTab",
    "Mark a tab you leave for the user. Use handoff for a tab the user must review, sign in on, or submit (a filled-in form, a sign-in page): when the turn ends it comes to the front of the user's browser. Use deliverable for a finished result. Nothing closes at turn end, so close tabs you're done with.",
    objectSchema(
      {
        id: { type: "string" },
        status: { type: "string", enum: ["deliverable", "handoff"] }
      },
      ["status"]
    )
  ),
  tool(
    "tab_groups",
    "Organize tabs into Chrome tab groups in the user's browser. list returns every group with its tab ids; ensure adds tabIds to the group whose title matches (creating it with color if none exists) and is the right choice for a group you keep adding to; create always makes a new group; add moves tabIds into groupId; update changes a group's title, color, or collapsed state; ungroup removes tabIds from their groups. Colors: grey, blue, red, yellow, green, pink, purple, cyan, orange. User Chrome backend only.",
    objectSchema(
      {
        action: { type: "string", enum: ["list", "create", "ensure", "add", "update", "ungroup"] },
        tabIds: { type: "array", items: { type: "string" }, minItems: 1 },
        groupId: { type: "number" },
        title: { type: "string" },
        color: {
          type: "string",
          enum: ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"]
        },
        collapsed: { type: "boolean" }
      },
      ["action"]
    )
  ),
  tool("tab_info", "Return id, title, and URL for the selected browser tab."),
  tool(
    "navigate",
    "Navigate the selected tab to an HTTP(S) URL.",
    objectSchema(
      {
        url: { type: "string" },
        timeoutMs: { type: "number", minimum: 0, maximum: 120000 },
        httpCredentials: {
          type: "object",
          description:
            "Username and password for HTTP authentication. Used for this URL's origin in this tab from now on.",
          properties: { username: { type: "string" }, password: { type: "string" } },
          required: ["username", "password"],
          additionalProperties: false
        },
        ignoreCertificateErrors: {
          type: "boolean",
          description:
            "Proceed past an untrusted certificate. Trusts this URL's host in this tab from now on; use only when the user expects the certificate to be untrusted."
        }
      },
      ["url"]
    )
  ),
  tool("back", "Navigate the selected tab back."),
  tool("forward", "Navigate the selected tab forward."),
  tool("reload", "Reload the selected tab."),
  tool(
    "snapshot",
    "Capture a fresh page accessibility tree with snapshot-scoped element refs. Prefer refs over coordinates and re-snapshot after every action. Long pages come 2,000 lines at a time: pass offset to read on in the same snapshot, or root to capture one part of the page.",
    objectSchema({
      depth: { type: "number", minimum: 1, maximum: 60 },
      boxes: { type: "boolean" },
      root: {
        description:
          "Capture only this element and what is under it: a ref from the latest snapshot, or a locator."
      },
      offset: {
        type: "number",
        minimum: 0,
        description:
          "Read on in the latest snapshot from this line instead of capturing a new one; its refs stay valid."
      }
    })
  ),
  tool(
    "screenshot",
    "Capture the selected viewport or one ref from the latest snapshot.",
    objectSchema({
      target: { type: "string" },
      type: { type: "string", enum: ["png", "jpeg"] },
      fullPage: { type: "boolean" },
      clip: {
        type: "object",
        properties: {
          x: { type: "number" },
          y: { type: "number" },
          width: { type: "number" },
          height: { type: "number" }
        },
        required: ["x", "y", "width", "height"],
        additionalProperties: false
      }
    })
  ),
  tool(
    "click",
    "Click an exact ref from the latest snapshot. Codevisor checks attachment, visibility, disabled state, and hit targeting before dispatching trusted CDP mouse input.",
    objectSchema(
      {
        ...targetProperties,
        doubleClick: { type: "boolean" },
        button: { type: "string", enum: ["left", "right", "middle"] }
      },
      ["target"]
    )
  ),
  tool(
    "drag",
    "Drag from one current snapshot ref to another using trusted CDP mouse input.",
    objectSchema(
      {
        startElement: { type: "string" },
        startTarget: { type: "string" },
        endElement: { type: "string" },
        endTarget: { type: "string" }
      },
      ["startTarget", "endTarget"]
    )
  ),
  tool(
    "hover",
    "Hover an exact ref from the latest snapshot.",
    objectSchema(targetProperties, ["target"])
  ),
  tool(
    "type",
    "Focus an editable ref and replace its text using trusted CDP text input.",
    objectSchema(
      {
        ...targetProperties,
        text: { type: "string" },
        slowly: { type: "boolean" },
        submit: { type: "boolean" }
      },
      ["target", "text"]
    )
  ),
  tool(
    "fill_form",
    "Fill several controls. Each field must contain target (a current ref) and value.",
    objectSchema({ fields: { type: "array", items: { type: "object" } } }, ["fields"])
  ),
  tool(
    "select_option",
    "Select values in a select ref from the latest snapshot.",
    objectSchema({ ...targetProperties, values: { type: "array", items: { type: "string" } } }, [
      "target",
      "values"
    ])
  ),
  tool(
    "press_key",
    "Press a key or chord in the page using trusted CDP keyboard input. Modifier keys held through key_down apply.",
    objectSchema({ key: { type: "string" } }, ["key"])
  ),
  tool(
    "key_down",
    "Hold a key down using trusted CDP keyboard input, like Playwright's keyboard.down. Held modifier keys (Shift, Control, Alt, Meta) apply to later key events until key_up.",
    objectSchema({ key: { type: "string" } }, ["key"])
  ),
  tool(
    "key_up",
    "Release a key held by key_down, like Playwright's keyboard.up.",
    objectSchema({ key: { type: "string" } }, ["key"])
  ),
  tool(
    "keyboard_type",
    "Type text at the currently focused page element using trusted CDP input. mode keys presses each character as a key event (Playwright's keyboard.type); the default inserts the text directly (keyboard.insertText).",
    objectSchema({ text: { type: "string" }, mode: { type: "string", enum: ["insert", "keys"] } }, [
      "text"
    ])
  ),
  tool(
    "wait",
    "Wait for visible page text, text disappearance, or a duration in seconds.",
    objectSchema({
      text: { type: "string" },
      textGone: { type: "string" },
      time: { type: "number", minimum: 0, maximum: 30 }
    })
  ),
  tool(
    "dialog",
    "Accept or dismiss the active JavaScript dialog.",
    objectSchema({ accept: { type: "boolean" }, promptText: { type: "string" } }, ["accept"])
  ),
  tool(
    "upload_files",
    "Set workspace files on a file-input ref from the latest snapshot.",
    objectSchema(
      { target: { type: "string" }, paths: { type: "array", items: { type: "string" } } },
      ["target", "paths"]
    )
  ),
  tool(
    "mouse_click",
    "Click CSS viewport coordinates only when no semantic ref exists. Coordinates match a Browser Use viewport screenshot.",
    objectSchema(
      {
        x: { type: "number" },
        y: { type: "number" },
        button: { type: "string", enum: ["left", "right", "middle"] },
        doubleClick: { type: "boolean" },
        keypress: { type: "array", items: { type: "string" } }
      },
      ["x", "y"]
    )
  ),
  tool(
    "mouse_move",
    "Move the page pointer to CSS viewport coordinates. While a button is held through mouse_down the move drags; steps interpolates intermediate moves like Playwright's mouse.move.",
    objectSchema(
      {
        x: { type: "number" },
        y: { type: "number" },
        steps: { type: "number", minimum: 1 },
        keys: { type: "array", items: { type: "string" } }
      },
      ["x", "y"]
    )
  ),
  tool(
    "mouse_down",
    "Press and hold a mouse button at the current pointer position (or x, y) using trusted CDP input, like Playwright's mouse.down. Pair with mouse_move and mouse_up to drag.",
    objectSchema({
      x: { type: "number" },
      y: { type: "number" },
      button: { type: "string", enum: ["left", "right", "middle"] },
      clickCount: { type: "number", minimum: 1 },
      keys: { type: "array", items: { type: "string" } }
    })
  ),
  tool(
    "mouse_up",
    "Release a mouse button held by mouse_down at the current pointer position (or x, y), like Playwright's mouse.up.",
    objectSchema({
      x: { type: "number" },
      y: { type: "number" },
      button: { type: "string", enum: ["left", "right", "middle"] },
      clickCount: { type: "number", minimum: 1 },
      keys: { type: "array", items: { type: "string" } }
    })
  ),
  tool(
    "mouse_drag",
    "Drag between CSS viewport coordinates.",
    objectSchema({
      startX: { type: "number" },
      startY: { type: "number" },
      endX: { type: "number" },
      endY: { type: "number" },
      path: {
        type: "array",
        items: {
          type: "object",
          properties: { x: { type: "number" }, y: { type: "number" } },
          required: ["x", "y"],
          additionalProperties: false
        },
        minItems: 2
      },
      keys: { type: "array", items: { type: "string" } }
    })
  ),
  tool(
    "mouse_scroll",
    "Scroll by CSS pixel deltas at x, y, or at the current pointer position when omitted.",
    objectSchema(
      {
        x: { type: "number" },
        y: { type: "number" },
        deltaX: { type: "number" },
        deltaY: { type: "number" },
        keypress: { type: "array", items: { type: "string" } }
      },
      ["deltaY"]
    )
  ),
  tool(
    "mouse_download_media",
    "Trigger a media download at CSS viewport coordinates.",
    objectSchema(
      {
        x: { type: "number" },
        y: { type: "number" },
        timeoutMs: { type: "number", minimum: 0, maximum: 120000 }
      },
      ["x", "y"]
    )
  ),
  tool(
    "dom_download_media",
    "Trigger a media download for a current snapshot ref.",
    objectSchema(
      {
        target: { type: "string" },
        timeoutMs: { type: "number", minimum: 0, maximum: 120000 }
      },
      ["target"]
    )
  ),
  tool(
    "dom_scroll",
    "Scroll the page or a current snapshot ref by CSS pixel deltas.",
    objectSchema(
      {
        target: { type: "string" },
        x: { type: "number" },
        y: { type: "number" }
      },
      ["x", "y"]
    )
  ),
  tool(
    "playwright.domSnapshot",
    "Return the selected tab's Playwright-style DOM accessibility snapshot."
  )
]
