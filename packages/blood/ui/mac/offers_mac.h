// Tables that a file or another package brings along. The linker puts those of one kind side by side, and who needs
// them asks for them. So nothing has to run when the program starts: Blood keeps no test result for a package that
// links such code, and every test of every app would run again after any change.
#pragma once
#include <stddef.h>

// Before a constant: offers it with the others of `kind`, a word of up to 16 letters. All of a kind have one type.
#ifdef __APPLE__
#define UI_OFFER(kind) __attribute__((used, section("__DATA," kind), no_sanitize("address"))) static const
#else
// A linker for Linux drops a section that only its marks lead to, unless it is retained.
#define UI_OFFER(kind) __attribute__((used, retain, section(kind), no_sanitize("address"))) static const
#endif
// The offers of `kind` in this program, `size` bytes each, and how many there are.
const void *ui_offers(const char *kind, size_t size, size_t *count);
