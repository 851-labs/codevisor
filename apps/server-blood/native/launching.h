#pragma once

#include <stddef.h>

char **split_words(const char *words, size_t length);

void close_inherited(int kept);
void reset_signals(void);
void use_environment(char **env);
