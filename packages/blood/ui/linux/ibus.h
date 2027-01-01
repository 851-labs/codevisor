// Input methods on X11, through IBus. Fcitx answers to the same name on the bus. On Wayland the compositor has them.
#pragma once
#include "desktop.h"
#include "keys.h"

// The text under the caret has the keyboard, or it moved. `at` is the caret in pixels of the screen. Without text to
// write in, or when the window loses the keyboard, call ibus_leaves().
void ibus_follows(Window *w, CaretNews news, const int32_t at[4]);
void ibus_leaves(Window *w);

// True when the input method sees the key first. It may take it, and if not, keys_enter() gets it a moment later. So do
// the keys after it, in their order.
bool ibus_sees(Window *w, uint32_t code, uint32_t held, Key key);
void ibus_sees_release(const Window *w, uint32_t code, uint32_t held, uint32_t sym);

// When a key waited for too long, for the loop that sleeps.
uint64_t ibus_due(void);
void ibus_run(uint64_t now);
