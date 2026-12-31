// A second stack on the main thread, for AppKit's side of blood_ui_poll (menu_mac.inc).
#pragma once
#include <stdbool.h>

// Makes the second stack, on which the first switch to it starts `run`. `run` must never return.
bool ui_stack_make(void (*run)(void));
// From the caller's stack to the second one, until that switches back.
void ui_stack_enter(void);
// From the second stack back to the caller's, until it enters again.
void ui_stack_leave(void);
