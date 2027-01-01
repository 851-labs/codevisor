// What a window draws on: the renderer with the text, the icons and the pictures of one window.
#pragma once
#include "../ui_renderer.h"
#include "text.h"

#include "../ui_picture_cache.h"

typedef struct UiCanvas UiCanvas;
// `arrived` is called from another thread when a picture is there that the last frame lacked.
UiCanvas *ui_canvas_create(const UiSurface *surface, UiExtent extent, void (*arrived)(void *window), void *window);
void ui_canvas_destroy(UiCanvas *c);
bool ui_canvas_resize(UiCanvas *c, UiExtent extent);
UiExtent ui_canvas_extent(const UiCanvas *c);
UiText *ui_canvas_text(UiCanvas *c);
UiRenderer *ui_canvas_renderer(UiCanvas *c);
// The frame that a window draws itself, or nothing where the system does.
typedef struct { float radius, shadow; bool dark; } UiEdge;
// Draws a frame and returns how long that took in microseconds, or 0 if there is none.
uint64_t ui_canvas_draw(UiCanvas *c, const UiScene *scene, uint32_t clear_rgba, UiEdge edge, uint64_t flags, UiPicturesCome come);
bool ui_canvas_save_png(UiCanvas *c, const char *path);
