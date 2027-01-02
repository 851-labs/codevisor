// What is dragged over a window, and out of it. The app says how it takes a drag a moment after it came, so the desktop
// hears of it with Desktop.answer.
#pragma once
#include "board.h"

// What the person asks for with the keys that they hold.
typedef enum { ASKS_NOTHING, ASKS_COPY, ASKS_MOVE, ASKS_LINK } DragWish;

// The drag is here, in points of the app, and whoever began it allows `ways`. The app answers later, except when nothing
// changed: then it returns true, and drag_way() still is the answer.
bool drag_over(Window *w, float x, float y, uint32_t ways, DragWish wish);
DragWay drag_way(void);
void drag_leaves(Window *w);
// The person let go over the window. Returns how the app takes it.
DragWay drag_lands(Window *w);

// The drag that the desktop has from us is over. Nothing happens if there is none.
void drag_ends(DragWay way);

// The person drags something out of a guest. False if the desktop doesn't take it.
bool drag_guest(Window *w, uint32_t slot, const GuestLoan *loan);

// The parcels of UI_PARCELS_OVER and UI_PARCELS_LANDED.
const Bytes *drag_parcels(uint32_t from);
void drag_forget(uint64_t host); // The window closes.
