// The links that the system opened with the app, the first before the others, until the app asks for them
// (host/app.blood). Only on the thread of the windows.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum { MOST_LINKS = 16, LONGEST_LINK = 8192 };
static struct { char *text; size_t size; } links[MOST_LINKS];
static uint32_t link_count;
static void drop_link(void) {
    free(links[0].text);
    memmove(links, links + 1, --link_count * sizeof *links);
}
static void keep_link(const char *text, size_t size) {
    char *copy = size && size <= LONGEST_LINK ? malloc(size) : NULL;
    if (!copy) return;
    memcpy(copy, text, size);
    if (link_count == MOST_LINKS) drop_link();
    links[link_count].text = copy;
    links[link_count++].size = size;
}
uint64_t blood_ui_app_take_link(uint8_t *out, uint64_t capacity) {
    if (!link_count) return 0;
    const size_t size = links[0].size;
    if (size > capacity) return size;
    memcpy(out, links[0].text, size);
    drop_link();
    return size;
}
