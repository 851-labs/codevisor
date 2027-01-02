// Single C SSOT for Blood's unified cross-platform WindowHost ABI (packages/blood/ui/host_abi.blood, 59
// host functions), shared by macOS (packages/blood/ui/mac/), Linux (packages/blood/ui/linux/), and Windows (packages/blood/ui/win/).
// GPU instance and event structs come from mac/ui_types.h (derived from packages/blood/ui/gpu_abi.blood).
// UiDisplayMetrics, UiA11yNode, UiImeCursor, UiLiveEventFn, and all 59 blood_ui_* prototypes
// come from ui_host_abi_gen.h (derived from packages/blood/ui/{display,a11y,host_abi}.blood via @derive(abi.C)).
#pragma once
#include "mac/ui_types.h"
#include "ui_host_abi_gen.h"

// blood_ui_open's kind (packages/blood/ui/host_abi.blood's SurfaceMode.open_bits()): a titled, resizable
// window, a borderless floating panel, or a transparent non-key overlay HUD; flag bits may be
// OR-ed in (flags == 0 keeps legacy Standard/FloatingPanel defaults).
#define UI_WINDOW_STANDARD        0u
#define UI_WINDOW_FLOATING_PANEL  1u
#define UI_WINDOW_OVERLAY_HUD     2u
#define UI_WINDOW_KIND_MASK       0x7Fu
#define UI_WINDOW_START_HIDDEN    0x80u
#define UI_WINDOW_HEADLESS_DAEMON 0x100u
#define UI_WINDOW_NO_KEY          0x200u
#define UI_WINDOW_IGNORES_MOUSE   0x400u
#define UI_WINDOW_ACTIVATING      0x800u
#define UI_WINDOW_UNIFIED_TOOLBAR 0x1000u
#define UI_WINDOW_SCALE_1X        0x2000u
#define UI_WINDOW_LIGHT           0x4000u
#define UI_WINDOW_TABBED          0x8000u
#define UI_WINDOW_AUXILIARY       0x10000u
#define UI_WINDOW_IN_PARTS        0x20000u

// Per-process window handle table capacity (matches packages/blood/ui/ui_host_table.h; handles pack
// ((gen << 32) | (slot + 1)) for ABA safety; 0 is invalid/full).
#ifndef UI_MAX_WINDOWS
#define UI_MAX_WINDOWS            16u
#endif

// Window stacking levels for blood_ui_set_window_level (packages/blood/ui/host_abi.blood's WindowLevel).
#define UI_WINDOW_LEVEL_NORMAL       0u
#define UI_WINDOW_LEVEL_FLOATING     1u
#define UI_WINDOW_LEVEL_STATUS       2u
#define UI_WINDOW_LEVEL_POPUP        3u
#define UI_WINDOW_LEVEL_SCREEN_SAVER 4u

// Pointer cursor shapes for blood_ui_set_cursor (packages/blood/ui/host_abi.blood's PointerCursor.raw()).
#define UI_CURSOR_DEFAULT   0u
#define UI_CURSOR_POINTER   1u
#define UI_CURSOR_TEXT      2u
#define UI_CURSOR_RESIZE_EW 3u
#define UI_CURSOR_RESIZE_NS 4u
#define UI_CURSOR_RESIZE_LEFT  5u
#define UI_CURSOR_RESIZE_RIGHT 6u
#define UI_CURSOR_RESIZE_UP    7u
#define UI_CURSOR_RESIZE_DOWN  8u
#define UI_CURSOR_LAST         UI_CURSOR_RESIZE_DOWN

// blood_ui_present_frame flag bits: synchronous subview transaction, or offscreen-only render.
#ifndef UI_PRESENT_SYNC_TX
#define UI_PRESENT_SYNC_TX        0x10u
#endif
#ifndef UI_PRESENT_OFFSCREEN
#define UI_PRESENT_OFFSCREEN      0x8u
#endif
// Only a timer asked for the frame, so nothing waits for the refresh that shows it.
#define UI_PRESENT_TIMER          0x20u


// HostEvent.kind values matching packages/blood/ui/shell_core.blood.
#define UI_EV_HOTKEY      11u
#define UI_EV_BLUR        12u
#define UI_EV_FOCUS       13u
#define UI_EV_MODS        14u
#define UI_EV_PREEDIT     15u
#define UI_EV_COMMIT      16u
#define UI_EV_A11Y_ACTION 17u
#define UI_EV_KEY_UP      18u
// macOS applicationShouldHandleReopen:hasVisibleWindows:; mods bit 0 and a are 1 when visible
// windows exist, 0 otherwise. Matches ui.EV_REOPEN in packages/blood/ui/host/abi.blood.
#define UI_EV_REOPEN      19u
// Host or compositor unmapped a previously visible window without closing it (for example,
// Wayland zwlr_layer_surface_v1.closed on output removal); mods and a are 0.
// Matches ui.EV_HIDDEN in packages/blood/ui/host/abi.blood.
#define UI_EV_HIDDEN      20u
// Miso's own kinds start at 1024: the hosts of Blood count up from 1, and its phones from 256.
// Something in ui.Look changed. Matches ui.engine.EV_LOOK.
#define UI_EV_LOOK        1024u
// Selects a and up to b, in UTF-16 units, in the text area that has the keyboard: what an input
// method or a screen reader asks for before it types over a range.
#define UI_EV_SELECT      1025u
// Something from another app is over the window or was dropped on it. Matches ui.engine.EV_DROP.
#define UI_EV_DROP        1026u
// Two fingers pinch on a trackpad: a = how much larger, in 65536ths.
#define UI_EV_PINCH       1027u
// The watched glass a lies over something dark (b = 1) or bright (b = 0) now. Matches ui.engine.EV_GLASS.
#define UI_EV_GLASS       1028u
// The app came to the front (a = 1) or went behind (a = 0). Only the host of the app itself gets it. Matches ui.EV_ACTIVE.
#define UI_EV_ACTIVE      1029u
// The pictures with the number a (`same` of a request) could not be drawn: b = UI_PICTURE_*, or 0 once one could again.
// Matches ui.engine.EV_PICTURE. Miso has the number 1029 for it, which is UI_EV_ACTIVE here, and 1030 is EV_PASTE_SELECTED.
#define UI_EV_PICTURE     1031u
#define UI_PICTURE_MISSING    1u
#define UI_PICTURE_UNREADABLE 2u
// Some of the window can be seen (a = 1) or none of it (a = 0), as behind another one. Matches ui.engine.EV_SEEN.
#define UI_EV_SEEN        1032u
// UI_EV_COMMIT mods bit: set when active marked/preedit text preceded the commit.
// UI_MOD_REPEAT (16u, disjoint from UI_COMMIT_COMPOSED) is set instead when an uncomposed
// commit came from OS key auto-repeat; the two flags are never combined.
#define UI_COMMIT_COMPOSED 1u
// EV_QUIT (kind == 10) mods bit set for app-level termination (Cmd+Q, Quit menu item, Dock Quit,
// AppleEvent, or OS logout/shutdown); 0u means single-window close; a == 0. Matches ui.QUIT_APP
// in packages/blood/ui/host/abi.blood.
#define UI_QUIT_APP       1u

// blood_ui_app_open and blood_ui_app_claim, matching packages/blood/ui/host/app.blood.
#define UI_APP_HEADLESS     1uLL
#define UI_APP_OUTSIDE_DOCK 2uLL
#define UI_CLAIM_ALONE      1uLL
#define UI_CLAIM_TAKEN      2uLL

// Wire key codes carried in HostEvent.a (matching packages/blood/ui/shell_core.blood's HOST_KEY_*).
// Arrow, function (F1..F12), and navigation/editing keys use AppKit function-key scalars
// 0xF700..0xF703, 0xF704..0xF70F, and 0xF727..0xF72D across macOS, Linux, and Windows
// without changing HostEvent layout.
#define UI_KEY_TAB        9
#define UI_KEY_ENTER      13
#define UI_KEY_ESCAPE     27
#define UI_KEY_SPACE      32
#define UI_KEY_BACKSPACE  127
#define UI_KEY_UP         0xF700
#define UI_KEY_DOWN       0xF701
#define UI_KEY_LEFT       0xF702
#define UI_KEY_RIGHT      0xF703
#define UI_KEY_F1         0xF704
#define UI_KEY_F2         0xF705
#define UI_KEY_F3         0xF706
#define UI_KEY_F4         0xF707
#define UI_KEY_F5         0xF708
#define UI_KEY_F6         0xF709
#define UI_KEY_F7         0xF70A
#define UI_KEY_F8         0xF70B
#define UI_KEY_F9         0xF70C
#define UI_KEY_F10        0xF70D
#define UI_KEY_F11        0xF70E
#define UI_KEY_F12        0xF70F
#define UI_KEY_INSERT     0xF727
#define UI_KEY_DELETE     0xF728
#define UI_KEY_HOME       0xF729
#define UI_KEY_END        0xF72B
#define UI_KEY_PAGE_UP    0xF72C
#define UI_KEY_PAGE_DOWN  0xF72D
// The first text command, in the order of ui.TextCommand. No keyboard sends these.
#define UI_KEY_COMMAND    0xF780

// UI_EV_A11Y_ACTION mods values (packages/blood/ui/shell_core.blood's A11Y_ACT_*).
#define UI_A11Y_ACT_PRESS 1u
#define UI_A11Y_ACT_FOCUS 2u
#define UI_A11Y_ACT_VOICE 3u
#define UI_A11Y_ACT_MENU 4u
// The host turns these two into a focus and an arrow key.
#define UI_A11Y_ACT_MORE 5u
#define UI_A11Y_ACT_LESS 6u
// A page further up or down in the list or scroll view around the node.
#define UI_A11Y_ACT_PAGE_UP 7u
#define UI_A11Y_ACT_PAGE_DOWN 8u
// UiA11yNode.role discriminants matching packages/blood/ui/a11y.blood's Role.raw().
#define UI_A11Y_ROLE_GROUP       0u
#define UI_A11Y_ROLE_GRID        1u
#define UI_A11Y_ROLE_SCROLL_VIEW 2u
#define UI_A11Y_ROLE_LIST        3u
#define UI_A11Y_ROLE_LIST_ITEM   4u
#define UI_A11Y_ROLE_HEADING     5u
#define UI_A11Y_ROLE_LABEL       6u
#define UI_A11Y_ROLE_BUTTON      7u
#define UI_A11Y_ROLE_TEXT_FIELD  8u
#define UI_A11Y_ROLE_SWITCH      9u
#define UI_A11Y_ROLE_DIALOG      10u
#define UI_A11Y_ROLE_EMBED       11u
#define UI_A11Y_ROLE_CHECK_BOX   12u
#define UI_A11Y_ROLE_RADIO       13u
#define UI_A11Y_ROLE_RADIO_GROUP 14u
#define UI_A11Y_ROLE_SLIDER      15u
#define UI_A11Y_ROLE_POP_UP      16u
#define UI_A11Y_ROLE_LINK        17u
#define UI_A11Y_ROLE_PROGRESS    18u
#define UI_A11Y_ROLE_DISCLOSURE  19u
#define UI_A11Y_ROLE_TEXT_AREA   20u
#define UI_A11Y_ROLE_SPLITTER    21u
#define UI_A11Y_ROLE_IMAGE       22u
#define UI_A11Y_ROLE_SEARCH_FIELD 23u
#define UI_A11Y_ROLE_SECRET_FIELD 24u
// UiA11yNode.acts, matching packages/blood/ui/a11y.blood's ACT_PRESS: a press does something.
#define UI_A11Y_CAN_PRESS 1u
// UiA11yNode.flags bits matching packages/blood/ui/a11y.blood's CHECKED/EXPANDED/SELECTED/DISABLED/COLLAPSED/READ_ONLY.
#define UI_A11Y_FLAG_CHECKED  1u
#define UI_A11Y_FLAG_EXPANDED 2u
#define UI_A11Y_FLAG_SELECTED 4u
#define UI_A11Y_FLAG_DISABLED 8u
#define UI_A11Y_FLAG_COLLAPSED 16u
#define UI_A11Y_FLAG_READ_ONLY 32u
// HAS_MENU alone is a context menu, MENU_BUTTON alone a pull-down button, and both a pop-up button.
#define UI_A11Y_FLAG_HAS_MENU 64u
#define UI_A11Y_FLAG_MENU_BUTTON 128u

// Modifier bits blood_ui_register_hotkey and HostEvent.mods share (bits 0..3).
// EV_RESIZE (kind == 2) carries logical client width/height in 1/16 pt in a/b (width = a / 16.0,
// height = b / 16.0).
// EV_SCROLL (kind == 6) carries 1/16 pt content-motion deltas in a/b (+a content right / viewport
// left, +b content down / viewport up, matching AppKit scrollingDelta{X,Y}) and also packs
// UI_WHEEL_* in bits 16..22; bits 0..3 stay unchanged.
#define UI_MOD_CMD   1u
#define UI_MOD_SHIFT 2u
#define UI_MOD_OPT   4u
#define UI_MOD_CTRL  8u
// Auto-repeat flag set on EV_KEY (kind == 7), EV_TEXT (kind == 8), and uncomposed UI_EV_COMMIT
// (kind == 16) events generated by OS key auto-repeat (never on UI_EV_MODS, UI_EV_KEY_UP,
// EV_SCROLL (kind == 6), composed UI_EV_COMMIT, or blood_ui_register_hotkey).
#define UI_MOD_REPEAT 16u
// EV_KEY also committed visible marked text during this key press.
#define UI_MOD_CONFIRMED 32u
// On EV_KEY, UI_EV_KEY_UP and UI_EV_MODS while the app asks for raw keys (IME_RAW_KEYS), and never else.
#define UI_MOD_CAPS_LOCK 64u
#define UI_MOD_FUNCTION 128u
// Set on EV_DOWN (kind == 4) when the press also gave its window the keyboard. The app then only takes it on
// scrollers and pane edges.
#define UI_PRESS_FIRST 0x00040000u
// Set on EV_MOVE (kind == 3) while no button is down. A menu or a drag to another app can keep a release.
#define UI_MOVE_FREE 0x40000000u
// EV_DOWN / EV_UP pointer button encoding in HostEvent.mods (bits 16..17; matches
// ui.engine.BUTTON_SHIFT / BUTTON_MASK in packages/blood/ui/window/core.blood). Bits 16..17 are disjoint
// from UI_MOD_* bits 0..5; the host distinguishes them by HostEvent.kind from EV_SCROLL
// (whose UI_WHEEL_PHASE_MASK reuses bits 16..18), EV_QUIT, EV_PREEDIT, EV_COMMIT, and
// EV_A11Y_ACTION.
#define UI_BUTTON_LEFT    0u
#define UI_BUTTON_RIGHT   1u
#define UI_BUTTON_MIDDLE  2u
#define UI_BUTTON_SHIFT   16u
#define UI_BUTTON_MASK    0x00030000u
// Non-zero return code from `blood_ui_close` (`0` = closed, deferred, or already closed/unknown).
// Enforced by macOS (windowed surfaces closed off the main thread) and Windows (windowed surfaces
// closed off their owning UI thread; Windows also sets ERROR_ACCESS_DENIED): both return
// UI_CLOSE_WRONG_THREAD without closing and leave the handle live. Linux still closes on the
// calling thread and returns 0. Headless shells may be closed from any thread once externally
// serialized.
#define UI_CLOSE_WRONG_THREAD 1uLL

// EV_SCROLL (kind == 6) high-bit packing inside HostEvent.mods (bits 16..22; 0 leaves legacy
// discrete/unphased wheel events identical across all platforms). Matches ui.engine.WHEEL_* in
// packages/blood/ui/shell_core.blood.
#define UI_WHEEL_PHASE_NONE       0u
#define UI_WHEEL_PHASE_MAY_BEGIN  1u
#define UI_WHEEL_PHASE_BEGAN      2u
#define UI_WHEEL_PHASE_CHANGED    3u
#define UI_WHEEL_PHASE_STATIONARY 4u
#define UI_WHEEL_PHASE_ENDED      5u
#define UI_WHEEL_PHASE_CANCELLED  6u
#define UI_WHEEL_PHASE_SHIFT      16u
#define UI_WHEEL_MOMENTUM_SHIFT   19u
#define UI_WHEEL_PHASE_MASK       (0x7u << UI_WHEEL_PHASE_SHIFT)
#define UI_WHEEL_MOMENTUM_MASK    (0x7u << UI_WHEEL_MOMENTUM_SHIFT)
#define UI_WHEEL_PRECISE          (1u << 22)

// IconRun.kind values (packages/blood/ui/gpu_abi.blood's ICON_*); bit 7 puts an icon on the overlay layer.
#define UI_ICON_SYMBOL     0u
#define UI_ICON_FILE       1u
#define UI_ICON_EMOJI      2u
#define UI_ICON_PREWARM    3u
#define UI_ICON_OVERLAY    0x80u
#define UI_ICON_MULTICOLOR 0x08u
#define UI_ICON_ULTRALIGHT 0x0Cu
#define UI_ICON_LARGE      0x8000u
#define UI_ICON_VIBRANT    0x4000u
#define UI_ICON_SMALL      0x2000u

// Generic haptic patterns (packages/blood/ui/host_abi.blood's HAPTIC_*).
#define UI_HAPTIC_ALIGNMENT    0u
#define UI_HAPTIC_LEVEL_CHANGE 1u
#define UI_HAPTIC_GENERIC      2u

// An ImageInst.image with UI_IMAGE_EXTERNAL set samples external texture slot
// (image & ~UI_IMAGE_EXTERNAL), 1..UI_MAX_EXTERNAL, rather than an uploaded image.
// Uploaded image ids are 1..UI_MAX_IMAGES; 0 names none.
#define UI_IMAGE_EXTERNAL 0x80000000u
// With UI_IMAGE_PICTURE set instead, the rest names a picture asked for in the same frame (picture.blood).
#define UI_IMAGE_PICTURE 0x40000000u
#define UI_MAX_EXTERNAL   64u
#define UI_MAX_IMAGES     1024u

// UiDisplayMetrics.flags bits (packages/blood/ui/display.blood's DISPLAY_*).
#define UI_DISPLAY_HAS_NOTCH       1u
#define UI_DISPLAY_IS_PRIMARY      2u
#define UI_DISPLAY_TOP_LEFT_ORIGIN 4u

// Capabilities.bits flags (packages/blood/ui/host_abi.blood's CAP_*), returned by blood_ui_capabilities().
#ifndef UI_CAP_DEFINES
#define UI_CAP_DEFINES
#define UI_CAP_TRIS              (1uLL << 0)
#define UI_CAP_ICONS             (1uLL << 1)
#define UI_CAP_GLASS             (1uLL << 2)
#define UI_CAP_HAPTICS           (1uLL << 3)
#define UI_CAP_HOTKEYS           (1uLL << 4)
#define UI_CAP_EXTERNAL_TEX      (1uLL << 5)
#define UI_CAP_SHADER_RELOAD     (1uLL << 6)
#define UI_CAP_UI_SCALE          (1uLL << 7)
#define UI_CAP_PANEL_ORIGIN      (1uLL << 8)
#define UI_CAP_LAYER_OVERLAY     (1uLL << 9)
#define UI_CAP_SCREEN_SHARE_PRIV (1uLL << 10)
#define UI_CAP_DOCK_ICON         (1uLL << 11)
#define UI_CAP_HIDE_TO_APP       (1uLL << 12)
#define UI_CAP_A11Y              (1uLL << 13)
#define UI_CAP_IME               (1uLL << 14)
// Bits 15..=17 are reserved in packages/blood/ui/window/caps.blood (do not advertise until promoted).
#define UI_CAP_QUAD_FROST        (1uLL << 18)
#define UI_CAP_DRAWN_MENUS       (1uLL << 19)
#define UI_CAP_DRAWN_ALERTS      (1uLL << 20)
#define UI_CAP_SELECTED_TEXT     (1uLL << 21)
#endif

// Prototype contracts for ui_host_abi_gen.h (59 WindowHost functions + Blood-side callback
// blood_ui_live_relayout_cb of type UiLiveEventFn; capability-gated fns return 0 cleanly when
// their UI_CAP_* bit is unset):
// - blood_ui_now_ns: returns monotonic host nanoseconds on the same clock domain as HostEvent.t_ns
//   (0 in headless stub builds or while a scripted --headless-render shell runs its simulated timeline).
// - blood_ui_close: returns 0 when the host was closed, deferred on a re-entrant same-thread borrow,
//   or already closed/unknown. Enforced by macOS (closing a windowed surface off the main thread)
//   and Windows (off its owning UI thread; also sets ERROR_ACCESS_DENIED): both return
//   UI_CLOSE_WRONG_THREAD without closing it. Linux still closes on the calling thread and returns
//   0. Headless shells may be closed from any thread when operations on the handle are externally
//   serialized.
// - blood_ui_set_theme: sets native window chrome appearance (light: 0 = dark, 1 = light; rejects > 1
//   or invalid host with 0; returns 1 when applied or headless, 0 when unsupported, e.g. Linux X11/Wayland).
// - blood_ui_set_glass (UI_CAP_GLASS): sets the whole-window native backdrop (active when either
//   glass_opacity or frost_opacity is > 0.002; turning both off restores the default backing and the
//   window's own theme). Per-quad QUAD_FROST overlay blur is advertised separately by UI_CAP_QUAD_FROST.
//   On Windows, blood_ui_capabilities() probes DWMWA_SYSTEMBACKDROP_TYPE once by creating and destroying
//   a hidden 1x1 HWND (retried if CreateWindowExW fails). On Windows 11 22H2+, blood_ui_set_glass
//   applies DWMSBT_TRANSIENTWINDOW (opaque when unfocused) on non-overlay DirectComposition windows;
//   calling off a windowed surface's owning UI thread returns 0 and sets ERROR_ACCESS_DENIED. Returns 0
//   on pre-22H2 and when activating glass on overlays (windowed or headless) or the opaque HWND
//   fallback (turning glass off there is a no-op returning 1). Non-overlay headless shells record the
//   state and return 1 when UI_CAP_GLASS is set, from any thread when externally serialized.
// - blood_ui_present_frame: clips is FrameBuffers.clips (StrokeInst.meta[0] / TriInst.meta[0]
//   index it; the host appends its own text and icon clips after it).
// - blood_ui_font_metrics: out[0..4] = ascent, descent (positive), leading, cap height in points;
//   returns slots written, 0 if none.
// - blood_ui_gpu_fence: pending token or zero if complete; zero selects the most recent submission.
// - blood_ui_watch_fd: registers a one-shot read-readiness watcher (macOS GCD dispatch source, Linux poll;
//   returns 0 when unsupported, e.g. Windows, or on invalid host/fd/capacity).
// - blood_ui_font_features: sets comma-separated OpenType features on face (0..255; empty clears); returns 1 on success, 0 on invalid syntax or when unsupported (Linux/Windows).
// - blood_ui_wait: waits up to wait_ms (capped at 2000 ms per call) for app-level wakeups when
//   zero windows are open; returns immediately on wait_ms == 0, inside a live-poll callback, in
//   stub builds, or on macOS when a scripted headless shell exists or any live shell inbox has
//   pending events. macOS pumps NSApp only on the main thread when initialized, not inside
//   sendEvent:, and no windowed shell is open (otherwise sleeps via poll(NULL, 0, capped)); Linux
//   (UI_LINUX_HAS_SHELL) waits via poll(NULL, 0, capped) (no-op in stub builds); Windows waits via
//   MsgWaitForMultipleObjectsEx(..., QS_ALLINPUT, MWMO_INPUTAVAILABLE) + pump_win_messages().
