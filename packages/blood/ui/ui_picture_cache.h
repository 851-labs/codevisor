#pragma once
#include "ui_renderer.h"

typedef struct {
    const QuadInst *quads; const TriInst *tris; const ImageInst *images; const StrokeInst *strokes;
    const IconRun *icons; const TextRun *runs; const ClipRect *clips; const uint8_t *text;
    uint32_t quad_count, tri_count, image_count, stroke_count, icon_count, run_count, clip_count;
    uint64_t text_len;
} UiScene;

typedef enum { UI_PICTURES_AT_ONCE, UI_PICTURES_LATER } UiPicturesCome;

typedef struct UiPictures UiPictures;
UiPictures *ui_pictures_create(UiRenderer *renderer, void (*arrived)(void *window), void *window);
void ui_pictures_destroy(UiPictures *all);
// Asks for the pictures that the scene names, and sends those that are ready to the renderer.
void ui_pictures_collect(UiPictures *all, const UiScene *scene, UiPicturesCome come);
// The number of the image to draw for `image`: another one while a picture isn't there yet.
uint32_t ui_pictures_shown(UiPictures *all, uint32_t image);
