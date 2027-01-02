#pragma once
// A part of the text that an input method is composing, in UTF-16 units.
typedef struct { LONG from, to; } Clause;

static bool is_converting(BYTE mark) { return mark == ATTR_TARGET_CONVERTED || mark == ATTR_TARGET_NOTCONVERTED; }

// The clause that Japanese input is converting, which the arrow keys choose. Windows marks each unit of the text.
static Clause clause_in(const BYTE *marks, LONG count) {
    Clause part = {0};
    while (part.from < count && !is_converting(marks[part.from])) part.from++;
    for (part.to = part.from; part.to < count && is_converting(marks[part.to]); part.to++) {}
    return part;
}
