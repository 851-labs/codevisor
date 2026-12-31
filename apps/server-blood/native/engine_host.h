#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

int64_t monotonic_ns(void);
bool write_output(const char *text, size_t length);
