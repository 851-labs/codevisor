// Which way letters run, for text with Hebrew or Arabic in it.
#pragma once
#include <stdint.h>

// Whether any letter runs from the right to the left.
bool ui_runs_backwards(const uint8_t *text, uint32_t len);
// Whether a paragraph does, which its first letter with a direction says.
bool ui_starts_backwards(const uint8_t *text, uint32_t len);
// The level of every byte of a paragraph: an even one runs from the left to the right, an odd one from the right to the
// left, and a higher one lies within a lower one.
void ui_levels(const uint8_t *text, uint32_t len, uint8_t *levels);
