// Guests: what a program of its own draws in the place of a `View.surface`, such as a web page (packages/blood/webview).
// No window of another program can lie in ours on Wayland, so the window draws the pixels of the guest itself, and gives
// it the pointer and the keys. Whoever brings a guest and its program see only this file.
//
// All of it runs on the thread that polls.
#pragma once
#include <stddef.h>
#include <stdint.h>

typedef struct { int32_t x, y, width, height; } GuestPart;
// Pixels as BGRA, and where they lie in the place of the guest. `changed` is what differs from the picture before it.
typedef struct {
    const uint8_t *pixels;
    uint32_t width, height, row;
    int32_t x, y;
    GuestPart changed;
} GuestPicture;

// What is held down: the shift key and so on, and the buttons of the pointer.
enum { HELD_SHIFT = 1, HELD_CONTROL = 2, HELD_ALT = 4, HELD_LOGO = 8, HELD_LEFT = 16, HELD_MIDDLE = 32, HELD_RIGHT = 64 };
typedef enum { GUEST_MOVES, GUEST_LEAVES, GUEST_DOWN, GUEST_UP, GUEST_SCROLLS } GuestAct;
typedef enum { GUEST_LEFT, GUEST_MIDDLE, GUEST_RIGHT, GUEST_BACK, GUEST_FORWARD } GuestButton;
// `x` and `y` from the corner of its place, and how far it scrolls, all in points of the desktop. `clicks` counts those
// that came soon after each other, and a wheel isn't `precise`.
typedef struct { uint32_t act, button, clicks, held, precise; float x, y, across, down; } GuestPointer;
// What a finger takes to move one end of what it selected, or the caret. Chromium, or whoever else draws the guest, moves it
// and hears the finger, and the window draws it. `x` and `y` are the corner of its square, as for the pointer, and the
// `strength` says from 0 to 1 how much it shows.
typedef enum { GUEST_GRIP_START, GUEST_GRIP_CARET, GUEST_GRIP_END } GuestGripSide;
typedef struct { uint32_t side; float x, y, strength; } GuestGrip;
// How far from it a finger still takes it.
enum { MOST_GUEST_GRIPS = 2, GUEST_GRIP_SIZE = 22, GUEST_GRIP_REACH = 10 };
// `has_menu`: the app shows a menu for what is selected. A finger takes the grips also while that is open, and closes it.
typedef struct { uint32_t count, has_menu; GuestGrip grips[MOST_GUEST_GRIPS]; } GuestGrips;
// A finger on a screen that feels them. Each has a number of its own while it is there.
typedef enum { GUEST_FINGER_DOWN, GUEST_FINGER_MOVES, GUEST_FINGER_UP, GUEST_FINGER_LOST } GuestFingerAct;
typedef struct { uint32_t act, id, held; float x, y; } GuestFinger;
// `code` counts as X11 does. `sym` is what the key means with what is held, as xkbcommon names it, `plain` what it is in
// a shortcut, and `text` what it types, or 0.
typedef struct { uint32_t down, repeats, code, sym, plain, text, held; } GuestKey;
// Where somebody can write in it, in points from the corner of its place.
typedef enum { GUEST_WRITES_NOTHING, GUEST_WRITES, GUEST_WRITES_SECRETS } GuestWriting;
typedef struct { uint32_t writing; float x, y, width, height; } GuestCaret;
// How a drag can end. Those that somebody allows are or-ed.
enum { GUEST_COPY = 1, GUEST_MOVE = 2, GUEST_LINK = 4 };
// What a drag carries: words, or the address of a link, or files. `files` are paths, each with a zero after it.
typedef struct { const uint8_t *text, *html, *link, *files; size_t text_size, html_size, link_size, files_size; } GuestLoad;
typedef enum { GUEST_DRAG_COMES, GUEST_DRAG_MOVES, GUEST_DRAG_LEAVES, GUEST_DRAG_LANDS } GuestDragAct;
// `x` and `y` as for the pointer. `is_own`: one of the guests lent it.
typedef struct { uint32_t act, ways, is_own; float x, y; } GuestDrag;
// What a guest lends. `name` is that of a file with these `bytes`, or empty. The picture is BGRA with its alpha in it, as
// many pixels to a point as the place of the guest has, and its corner lies so many pixels from the pointer.
typedef struct {
    uint32_t ways;
    GuestLoad load;
    const char *name;
    const uint8_t *bytes, *picture;
    size_t size;
    uint32_t width, height;
    int32_t x, y;
} GuestLoan;
// What was copied, in each form that there is.
typedef struct { const uint8_t *text, *html, *png; size_t text_size, html_size, png_size; } GuestCopy;

// A sheet in millimeters, as it is when it stands upright, and then whether the page lies across it.
typedef struct { float width, height, top, right, bottom, left; uint32_t is_across; } GuestPaper;
// What of it goes to paper: everything, what somebody selected in it, a few of the pages, or nothing after all.
typedef enum { GUEST_PRINTS_ALL, GUEST_PRINTS_SELECTED, GUEST_PRINTS_PAGES, GUEST_PRINTS_NOTHING } GuestPrinting;
// From the first to the last of them, both counted from 0.
typedef struct { uint32_t first, last; } GuestPages;
enum { MOST_GUEST_PAGES = 64 };
typedef struct { uint32_t what; GuestPaper paper; uint32_t page_count; GuestPages pages[MOST_GUEST_PAGES]; } GuestPrint;

typedef struct {
    // Its place has this size in pixels now, with so many pixels to a point, on a screen that shows something new so often
    // in a second.
    void (*lies)(void *guest, uint32_t width, uint32_t height, float scale, float each_second);
    // Whether the window has a place for it at all, also under something else.
    void (*shows)(void *guest, bool shows);
    // The newest picture, or false when it is the one from before. With `anew` always the newest that there is.
    bool (*draws)(void *guest, bool anew, GuestPicture *out);
    void (*points)(void *guest, const GuestPointer *what);
    void (*touches)(void *guest, const GuestFinger *what);
    void (*presses)(void *guest, const GuestKey *key);
    // An input method typed this, or shows this while it isn't sure yet, with what is being chosen in bytes.
    void (*types)(void *guest, const char *text, size_t size);
    void (*marks)(void *guest, const char *text, size_t size, int32_t from, int32_t to);
    void (*has_keyboard)(void *guest, bool has);
    // The clipboard has something else since the last time. This comes right before what could paste it.
    void (*finds)(void *guest, const GuestCopy *copy);
    // The middle button goes down right after this, and pastes where it points what somebody selected last in any program.
    void (*pastes)(void *guest, const GuestCopy *selected);
    // Somebody drags something over it, and says with guest_takes() how it would take that. `load` only as it comes, and
    // never for what a guest lent itself.
    void (*drags)(void *guest, const GuestDrag *over, const GuestLoad *load);
    // What it lent landed somewhere in one of these ways, or nowhere with 0.
    void (*lent)(void *guest, uint32_t way, float x, float y);
    // How the person wants what guest_prints() asked for.
    void (*prints)(void *guest, uint32_t number, const GuestPrint *how);
} GuestCalls;

// It is in the place of surface `slot` of the window from now on, also when it was in another one. Each slot is its own,
// whatever window it is in. False without room.
bool guest_arrives(uint64_t host, uint32_t slot, const GuestCalls *calls, void *guest);
void guest_leaves(uint32_t slot);
// Its first good picture is there, and from now on the window shows it.
void guest_appears(uint32_t slot);
// It has another picture.
void guest_redraws(uint32_t slot);
// The image that stands for it in a frame, with UI_IMAGE_EXTERNAL, and how many pixels it has to a point of the app. Where
// the app puts it the window shows what the guest shows at that time. 0 if there is no such guest.
uint32_t guest_image(uint32_t slot, double *scale);
// The app gives it the keyboard of its window, or takes it back. A click into it gives it the keyboard at once.
void guest_has_keyboard(uint32_t slot, bool has);
// A key that it has no use for.
void guest_returns_key(uint32_t slot, const GuestKey *key);
typedef enum {
    GUEST_ARROW, GUEST_HAND, GUEST_TEXT, GUEST_ACROSS, GUEST_UPRIGHT, GUEST_NWSE, GUEST_NESW, GUEST_NOTHING, GUEST_COPIES, GUEST_MOVING, GUEST_LINKS
} GuestCursor;
void guest_points_as(uint32_t slot, GuestCursor cursor);
void guest_writes_at(uint32_t slot, const GuestCaret *caret);
void guest_grips(uint32_t slot, const GuestGrips *grips);
void guest_copies(uint32_t slot, const GuestCopy *copy);
// Somebody selected this in it, for the middle button to paste elsewhere.
void guest_selects(uint32_t slot, const char *text, size_t size);
void guest_takes(uint32_t slot, uint32_t way);
// Somebody drags this out of it with the press that it has. False if that is over already, and then `lent` doesn't come.
bool guest_lends(uint32_t slot, const GuestLoan *loan);
// It wants to print something called `title`. The desktop asks the person how, beginning with `usual`, and `prints` comes
// once. Then the guest lays it out and gives it as a PDF with guest_printed(). `number` is its own for it.
void guest_prints(uint32_t slot, uint32_t number, const char *title, const GuestPaper *usual, bool has_selected);
// Takes the file. The guest may be gone by then.
void guest_printed(uint32_t number, const char *title, int file);
// It can't print any more what the person is still being asked about.
void guest_stops_printing(uint32_t slot);
// Calls `ready` whenever there is something to read from `file`. -1 for none.
void guests_listen(int file, void (*ready)(void));
// The app looks for news, as after an event.
void guests_wake(void);
// Whether the desktop asks for dark, which the program of a guest hears from it too. The app can look another way.
bool guests_have_dark_desktop(void);
// Whether a finger can touch them. The program of a guest has no display to find out from.
bool guests_feel_fingers(void);
