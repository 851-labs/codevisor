// What the client and its browser say to each other. Each message is a `Head` and then `size` bytes.
//
// Chromium runs in a program of its own (browser/). On Windows its sandbox needs that: only the bootstrap of CEF can
// start it, and that one takes our code as a library. On Linux no program can put a window into one of another on
// Wayland, so the page is drawn into memory that both have, and the client shows it. A crash of Chromium then doesn't
// take the app along either.
#pragma once
#include <stdint.h>

typedef struct { uint32_t slot; int32_t kind; uint32_t size; } Head;

// From the client. The numbers before 100 are the actions of native.blood.
enum {
    ACTION_VISIT, ACTION_BACK, ACTION_FORWARD, ACTION_RELOAD, ACTION_LOAD_ANEW, ACTION_STOP, ACTION_FOCUS, ACTION_CLOSE,
    ACTION_CAPTURE, ACTION_SHOW, ACTION_END_FIND, ACTION_FIND, ACTION_FIND_NEXT, ACTION_FIND_BEFORE, ACTION_ZOOM_IN,
    ACTION_ZOOM_OUT, ACTION_ZOOM_RESET, ACTION_ANSWER, ACTION_CANCEL_FILE, ACTION_OPEN_FILE, ACTION_REVEAL_FILE,
    ACTION_CLEAR_FILE, ACTION_TOOLS, ACTION_CHECK, ACTION_FREEZE, ACTION_THAW, ACTION_DEVICE, ACTION_FETCH,
    ACTION_ASK_CLOSE, ACTION_OFFER, ACTION_SPEAK, ACTION_POINT, ACTION_CHOOSE = 33, ACTION_GIVE_FILES,
    ACTION_LEAVE, ACTION_RUN, ACTION_EVALUATE, ACTION_PRINT,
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
    // For all pages, in slot 0. A byte, 1 or 0: whether the app is dark.
    ASK_DARK,
    // ---- Only on Linux, as ../ui/linux/guests.h says them
    // `GuestPointer`
    ASK_POINTER = 200,
    // `GuestFinger`
    ASK_TOUCH,
    // `GuestKey`
    ASK_KEY,
    // `Marked`, then text that an input method hasn't decided yet.
    ASK_MARK,
    // Text that an input method has decided.
    ASK_TYPE,
    // A byte, 1 or 0: whether the page has the keyboard, and whether anybody sees it.
    ASK_KEYBOARD,
    ASK_SEEN,
    // What the clipboard of the system has: `Copied`, then its parts.
    ASK_CLIPBOARD,
    // `Dragged`, then the parts of what it carries, if it comes from elsewhere and is new.
    ASK_DRAG,
    // `LentEnd`: what the page lent isn't on its way any more.
    ASK_LENT,
    // The same as ASK_CLIPBOARD, but of what somebody selected last in any program. The middle button goes down next.
    ASK_PASTE,
    // `PrintAnswer`: how the person wants what SAY_PRINTS asked for.
    ASK_PRINT,
};
// From the browser.
enum {
    // What changed in a page, as native.blood reads it.
    SAY_UPDATE,
    // `Picture`, then its pixels as RGBA. The update that announces it comes after it.
    SAY_PICTURE,
    // Chromium is done with the page, and nothing needs its place in the client any more.
    SAY_GONE,
    // A message for whoever drives the page over Chromium's protocol for developers, as JSON.
    SAY_HEARD,
    // ---- Only on Linux
    // `Sheet`, and with it a file of memory that has the frames of the page from now on.
    SAY_SHEET = 200,
    // That one has a new frame. The client hears of no other until it has taken this one.
    SAY_FRAME,
    // `GuestKey`: the page has no use for it.
    SAY_KEY,
    // A `GuestCursor`, as an int32_t.
    SAY_CURSOR,
    // `GuestCaret`
    SAY_CARET,
    // What a page copied: `Copied`, then its parts.
    SAY_CLIPBOARD,
    // A path: open the file, or show it in its folder.
    SAY_OPEN_FILE,
    SAY_SHOW_FILE,
    // A uint32_t: how the page would take what is over it, as one of the ways of guests.h.
    SAY_TAKES,
    // `Lending`, then its parts. ASK_LENT answers it, sooner or later.
    SAY_LENDS,
    // Text that somebody selected in the page.
    SAY_SELECTED,
    // `PrintQuestion`, then the title. ASK_PRINT answers it.
    SAY_PRINTS,
    // For all pages, in slot 0, since that one can be gone: a uint32_t, the number of the question, then the title, and with
    // it a file that has the pages as a PDF.
    SAY_PRINTED,
    // `GuestGrips`
    SAY_GRIPS,
};
// `window` only on Windows. Pixels for each point, and how often in a second the screen shows something new, only on Linux.
typedef struct { uint64_t window; int32_t width, height; float scale, each_second; } Place;
typedef struct { Place place; uint32_t address_size, unused; } Opening;
typedef struct { uint32_t width, height; } Picture;

// What a page says whose program is gone. Chromium has no number of this size.
enum { CRASHED_ERROR = -1000, NO_SANDBOX_ERROR = -1001 };

#define BROWSER_FOLDER "browser"
#define BROWSER_PROGRAM "codevisor-browser"
// A trial keeps its downloads in its own folder.
#define TRIAL_SWITCH "--codevisor-trial"
// Where the browser keeps its profile for the next time. Without it the profile goes with the browser.
#define PROFILE_SWITCH "--codevisor-profile="

#ifdef _WIN32
// The registered message with which a page gives a key to the window of the client (ui/windows/surface_views.inc). Its
// WPARAM is the key, the message that it was << 16 and the modifiers << 32, and its LPARAM that of the key.
#define KEY_MESSAGE L"BloodUiSurfaceKey"
enum { KEY_SHIFT = 1, KEY_CONTROL = 2, KEY_ALT = 4 };

// `<handle to read from>,<handle to write to>`
#define PIPES_SWITCH L"--codevisor-pipes="
#else
#include <stdatomic.h>
#include "../ui/linux/guests.h"

// The number of the socket that the browser inherits.
#define SOCKET_SWITCH "--codevisor-socket="
// Chromium runs without its sandbox only if somebody who works on the app wants it, as in a container that allows none.
#define NO_SANDBOX_VARIABLE "CODEVISOR_BROWSER_NO_SANDBOX"
// How the browser ends when this computer allows it no sandbox.
enum { EXIT_NO_SANDBOX = 77 };

// Three frames in a file of memory. Each side has one for itself, and the third is between them: `middle` is its number,
// with FRESH if the client hasn't had it. So neither ever waits for the other.
enum { FRAMES = 3, FRESH = 4 };
// A frame can have fewer pixels than there is room for, and lie anywhere in the place of the page.
typedef struct { uint32_t width, height; int32_t x, y; GuestPart changed; } Frame;
typedef struct { _Atomic uint32_t middle; Frame frames[FRAMES]; } Frames;
// The pixels of the three follow after this, each BGRA, `width * 4` bytes for a row.
enum { FRAMES_ROOM = 4096 };
typedef struct { uint32_t room, unused; } Sheet; // Bytes for the pixels of each.

// What of the text is being chosen, in bytes.
typedef struct { int32_t from, to; } Marked;
// How many bytes of plain text, HTML and PNG follow each other.
typedef struct { uint32_t text, html, png, unused; } Copied;
// How many bytes of text, HTML, a link and the paths of files follow each other.
typedef struct { uint32_t text, html, link, files; } Load;
typedef struct { GuestDrag drag; Load load; } Dragged;
typedef struct { uint32_t way; float x, y; } LentEnd;
// After the load the name of a file, its bytes, and the picture, BGRA. Its corner lies so many pixels from the pointer.
typedef struct { uint32_t ways; Load load; uint32_t name, bytes, width, height; int32_t x, y; } Lending;
typedef struct { uint32_t number, has_selected; GuestPaper usual; } PrintQuestion;
typedef struct { uint32_t number; GuestPrint how; } PrintAnswer;
#endif
