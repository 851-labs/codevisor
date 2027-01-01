// Screen readers, over AT-SPI. Nothing is connected until the desktop says that somebody uses one.
#pragma once
#include "desktop.h"

void a11y_opens(Window *w);
void a11y_closes(Window *w);
void a11y_renamed(Window *w);
void a11y_focus(Window *w); // It got the keyboard or lost it.
void a11y_settle(void); // Before the app sleeps: says where the caret is now.
