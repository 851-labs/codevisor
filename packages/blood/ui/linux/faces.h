// The fonts of the interface, as bytes in the program.
#pragma once
#include <stddef.h>
#include <stdint.h>

typedef enum { UI_OWN_NONE, UI_OWN_SANS, UI_OWN_ITALIC, UI_OWN_MONO } UiOwnFace;
const uint8_t *ui_own_face(UiOwnFace face, size_t *len);
