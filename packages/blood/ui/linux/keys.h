// A key that the person pressed, as it was then. The input method may look at it before the app.
#pragma once
#include <stdint.h>

typedef struct {
    uint32_t sym;   // What it types, as xkbcommon names it.
    uint32_t chord; // What it is in a shortcut.
    uint32_t text;  // The letter that it types, or 0.
    uint32_t mods;  // UI_MOD_*
    uint32_t code;  // Of xkb, or 0 for one that nobody pressed.
    enum { KEY_PRESSED, KEY_REPEATS } how;
} Key;
