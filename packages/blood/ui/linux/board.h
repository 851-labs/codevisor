// The clipboards of the system, and what we gave them.
#pragma once
#include "parcels.h"

// System clipboard notifications never request a representation from the owner.
void clipboard_changed(void);
// What is on a board for the app: our own cargo if we put it there last, or what another app has.
Source board_source(const Window *w, Board board);
// Puts the cargo there, which then is the board's.
bool board_write(const Window *w, Board board, Cargo *cargo);
// The cargo of a private board that tests made, or NULL.
Cargo *board_of_tests(void);
// Our cargo on a board of the system, or NULL. For wayland_boards.c and x11_boards.c, which hand it out.
Cargo *board_cargo(Board board);
// Another cargo is there now, or with NULL one of another app.
void board_keep(Board board, Cargo *cargo);
