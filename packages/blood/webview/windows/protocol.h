// What the client and its browser say to each other, over two pipes. Each message is a `Head` and then `size` bytes.
//
// Chromium runs in a program of its own. Its sandbox needs that on Windows: only the bootstrap of CEF can start it, and
// that one takes our code as a library (browser/main.c). A crash of Chromium then doesn't take the app along either.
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
    // `Place`: the page that a popup already has goes into this window of the client.
    ASK_ADOPT,
    // `Place`: the client's window has another size now.
    ASK_SIZE,
    // The last SAY_UPDATE was read, so the next one may come.
    ASK_MORE,
    // Somebody did something to the page that it may not have noticed itself.
    ASK_TOUCHED,
    ASK_END,
};
// From the browser.
enum {
    // What changed in a page, as native.blood reads it.
    SAY_UPDATE,
    // `Picture`, then its pixels as RGBA. The update that announces it comes after it.
    SAY_PICTURE,
    // Chromium is done with the page, and nothing needs the client's window any more.
    SAY_GONE,
};
typedef struct { uint64_t window; int32_t width, height; } Place;
typedef struct { Place place; uint32_t address_size; } Opening;
typedef struct { uint32_t width, height; } Picture;

// What a page says whose program is gone. Chromium has no number of this size.
enum { CRASHED_ERROR = -1000 };

// The registered message with which a page gives a key to the window of the client (ui/windows/surface_views.inc). Its
// WPARAM is the key, the message that it was << 16 and the modifiers << 32, and its LPARAM that of the key.
#define KEY_MESSAGE L"BloodUiSurfaceKey"
enum { KEY_SHIFT = 1, KEY_CONTROL = 2, KEY_ALT = 4 };

#define BROWSER_FOLDER L"browser"
#define BROWSER_PROGRAM L"codevisor-browser.exe"
// `<handle to read from>,<handle to write to>`
#define PIPES_SWITCH L"--codevisor-pipes="
// A trial keeps its downloads in its own folder.
#define TRIAL_SWITCH L"--codevisor-trial"
