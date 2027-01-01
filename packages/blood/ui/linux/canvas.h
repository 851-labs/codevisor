// What a window draws on: the renderer with the text, the icons and the pictures of one window.
#pragma once
#include "../ui_renderer.h"
#include "text.h"

typedef struct {
    const QuadInst *quads; const TriInst *tris; const ImageInst *images; const StrokeInst *strokes;
    const IconRun *icons; const TextRun *runs; const ClipRect *clips; const uint8_t *text;
    uint32_t quad_count, tri_count, image_count, stroke_count, icon_count, run_count, clip_count;
    uint64_t text_len;
} UiScene;

typedef enum { UI_PICTURES_AT_ONCE, UI_PICTURES_LATER } UiPicturesCome;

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

typedef struct UiPictures UiPictures;
UiPictures *ui_pictures_create(UiRenderer *renderer, void (*arrived)(void *window), void *window);
void ui_pictures_destroy(UiPictures *all);
// Asks for the pictures that the scene names, and sends those that are ready to the renderer.
void ui_pictures_collect(UiPictures *all, const UiScene *scene, UiPicturesCome come);
// The number of the image to draw for `image`: another one while a picture isn't there yet.
uint32_t ui_pictures_shown(UiPictures *all, uint32_t image);
