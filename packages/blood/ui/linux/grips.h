// How the window draws the grips of a guest (guests.h), and when a finger takes one. All places are in points of the window
// from the corner of the guest, whose own points are `1 / zoom` of them.
#pragma once
#include "desktop.h"
#include "guests.h"

bool grips_feel(const GuestGrips *g, float zoom, float x, float y);
// Adds them to the scene, over an image with these `flags`. `clip` is the part of the window that they stay in.
void grips_draw(const GuestGrips *g, UiScene *scene, float x, float y, float zoom, uint32_t flags, uint32_t clip);
