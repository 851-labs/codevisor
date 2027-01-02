// What the client and its browser say to each other. Each message is a `Head` and then `size` bytes.
//
// Chromium runs in a program of its own (browser/). On Windows its sandbox needs that: only the bootstrap of CEF can
// start it, and that one takes our code as a library. On Linux no program can put a window into one of another on
// Wayland, so the page is drawn into memory that both have, and the client shows it. A crash of Chromium then doesn't
// take the app along either.
#pragma once
#include <stdint.h>

typedef struct { uint32_t slot; int32_t kind; uint32_t size; } Head;

// From the client. The numbers up to 29 are the actions of native.blood.
enum {
    ACTION_VISIT, ACTION_BACK, ACTION_FORWARD, ACTION_RELOAD, ACTION_LOAD_ANEW, ACTION_STOP, ACTION_FOCUS, ACTION_CLOSE,
    ACTION_CAPTURE, ACTION_SHOW, ACTION_END_FIND, ACTION_FIND, ACTION_FIND_NEXT, ACTION_FIND_BEFORE, ACTION_ZOOM_IN,
    ACTION_ZOOM_OUT, ACTION_ZOOM_RESET, ACTION_ANSWER, ACTION_CANCEL_FILE, ACTION_OPEN_FILE, ACTION_REVEAL_FILE,
    ACTION_CLEAR_FILE, ACTION_TOOLS, ACTION_CHECK, ACTION_FREEZE, ACTION_THAW, ACTION_DEVICE, ACTION_FETCH,
    ACTION_ASK_CLOSE, ACTION_OFFER,
    // `Opening`, then the address, then the session of a proxy as JSON.
    ASK_OPEN = 100,
    // `Place`: the client has taken the page that a popup already has.
    ASK_ADOPT,
    // `Place`: the page has another size now.
    ASK_SIZE,
    // The last SAY_UPDATE was read, so the next one may come.
    ASK_MORE,
    // Somebody did something to the page that it may not have noticed itself.
    ASK_TOUCHED,
    ASK_END,
    // ---- Only on Linux
    // `Pointer`
    ASK_POINTER = 200,
    // `KeyPress`
    ASK_KEY,
    // `Marked`, then text that an input method hasn't decided yet.
    ASK_MARK,
    // Text that an input method has decided.
    ASK_TYPE,
    // 1 or 0: whether the page has the keyboard.
    ASK_KEYBOARD,
    // 1 or 0: whether anybody sees the page.
    ASK_SEEN,
    // What the clipboard of the system has: `Copied`, then its parts.
    ASK_CLIPBOARD,
};
// From the browser.
enum {
    // What changed in a page, as native.blood reads it.
    SAY_UPDATE,
    // `Picture`, then its pixels as RGBA. The update that announces it comes after it.
    SAY_PICTURE,
    // Chromium is done with the page, and nothing needs its place in the client any more.
    SAY_GONE,
    // ---- Only on Linux
    // `Sheet`, and with it a file of memory with the frames of the page from now on.
    SAY_SHEET = 200,
    // That one has a new frame. The client asks for no other until it has taken this one.
    SAY_FRAME,
    // `KeyPress`: the page has no use for it.
    SAY_KEY,
    // One of ui.Cursor, as an int32_t.
    SAY_CURSOR,
    // `Caret`
    SAY_CARET,
    // What a page copied: `Copied`, then its parts.
    SAY_CLIPBOARD,
    // A path: open the file, or show it in its folder.
    SAY_OPEN_FILE,
    SAY_SHOW_FILE,
};
// `window` only on Windows, and `scale`, pixels for each point, only on Linux.
typedef struct { uint64_t window; int32_t width, height; float scale; uint32_t unused; } Place;
typedef struct { Place place; uint32_t address_size, unused; } Opening;
typedef struct { uint32_t width, height; } Picture;

// What a page says whose program is gone. Chromium has no number of this size.
enum { CRASHED_ERROR = -1000 };

#define BROWSER_FOLDER "browser"
#define BROWSER_PROGRAM "codevisor-browser"
// A trial keeps its downloads in its own folder.
#define TRIAL_SWITCH "--codevisor-trial"

#ifdef _WIN32
// The registered message with which a page gives a key to the window of the client (ui/windows/surface_views.inc). Its
// WPARAM is the key, the message that it was << 16 and the modifiers << 32, and its LPARAM that of the key.
#define KEY_MESSAGE L"BloodUiSurfaceKey"
enum { KEY_SHIFT = 1, KEY_CONTROL = 2, KEY_ALT = 4 };

// `<handle to read from>,<handle to write to>`
#define PIPES_SWITCH L"--codevisor-pipes="
#else
#include <stdatomic.h>

// The number of the socket that the browser inherits.
#define SOCKET_SWITCH "--codevisor-socket="

// Pixels of the page.
typedef struct { int32_t x, y, width, height; } Part;
// Three frames in a file of memory. Each side has one for itself, and the third is between them: `middle` is its number,
// with FRESH if the client hasn't had it. So neither ever waits for the other.
enum { FRAMES = 3, FRESH = 4 };
typedef struct {
    _Atomic uint32_t middle;
    // What changed in each since the frame that the client took before it.
    Part changed[FRAMES];
} Frames;
enum { FRAMES_ROOM = 4096 }; // Then the pixels of the three, each BGRA, `width * 4` bytes for a row.
typedef struct { uint32_t width, height; } Sheet;

typedef enum { POINTER_MOVES, POINTER_LEAVES, POINTER_DOWN, POINTER_UP, POINTER_SCROLLS } PointerKind;
// `x` and `y` in points from the corner of the page, and `across` and `down` in points too.
typedef struct { int32_t kind; float x, y, across, down; uint32_t held, button, clicks, is_precise; } Pointer;
// What is held down, for `held` in all of these: the shift key and so on, and the buttons of the pointer.
enum { HELD_SHIFT = 1, HELD_CONTROL = 2, HELD_ALT = 4, HELD_LOGO = 8, HELD_LEFT = 16, HELD_MIDDLE = 32, HELD_RIGHT = 64 };
enum { BUTTON_LEFT, BUTTON_MIDDLE, BUTTON_RIGHT, BUTTON_BACK, BUTTON_FORWARD };
// `code` counts as X11 does, `sym` is what the key means with what is held, as xkbcommon names it, and `plain` what it
// means on its own. `text` is what it types, or 0.
typedef struct { uint32_t is_down, repeats, code, sym, plain, text, held; } KeyPress;
// What of the text is being chosen, in bytes.
typedef struct { int32_t from, to; } Marked;
// Whether somebody can type at the caret, and where that is, in points.
typedef enum { CARET_NOWHERE, CARET_IN_TEXT, CARET_IN_SECRET } CaretKind;
typedef struct { int32_t kind; float x, y, width, height; } Caret;
// How many bytes of plain text, HTML and PNG follow each other.
typedef struct { uint32_t text, html, png; } Copied;
#endif
