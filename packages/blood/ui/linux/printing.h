// What the guests print: see guests.h and printing.c.
#pragma once
#include "desktop.h"
#include "guests.h"

typedef struct { uint32_t slot, number; GuestPaper usual; } Printing;
// guests_print() has the answer, which may come at once.
void printing_asks(Window *w, const Printing *what, const char *title, bool has_selected);
void printing_sends(uint32_t number, const char *title, int file);
// Closes the dialog of this guest, if one is open. What the person has chosen already still goes to paper.
void printing_ends(uint32_t slot);
// In guests.c.
void guests_print(uint32_t slot, uint32_t number, const GuestPrint *how);
