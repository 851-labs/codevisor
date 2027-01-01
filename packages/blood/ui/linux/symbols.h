// The symbols that stand for SF Symbols on Linux, by their names. icons.c draws them.
#pragma once
#include <stddef.h>

// `commands` has one or more layers. S strokes what follows, F fills it and strokes its edge, and K cuts its strokes
// out of the layers before. Then M and L take one point, C takes three and Z none. The points are in point sizes from
// the middle of the symbol, with y going down.
typedef struct { const char *name, *commands; const float *at; } UiSymbol;
// In the order of their names.
extern const UiSymbol ui_symbols[];
extern const size_t ui_symbol_count;
