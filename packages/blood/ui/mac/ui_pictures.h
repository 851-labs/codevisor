// Pictures a program paints itself and names in `View.picture`. `metal_mac.m` holds the pixels, see
// `pictures_mac.inc`.
#pragma once
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#include <stdbool.h>
#include <stdint.h>
#include "offers_mac.h"

/// Paints `name` into a context `width` by `height` pixels large with the origin at the top left. It runs away from
/// the main thread. False leaves the picture empty, and `View.picture_failure` says `Unreadable`.
typedef bool (*UiPicturePainter)(CGContextRef context, const char *name, uint32_t width, uint32_t height);

typedef struct UiPainterOffer { const char *prefix; UiPicturePainter paint; } UiPainterOffer;
/// `paint` answers for every picture whose name starts with `prefix`. `name` is only for the compiler.
#define UI_PICTURE_PAINTER(name, prefix, paint) UI_OFFER("ui_painters") UiPainterOffer name = { prefix, paint }

/// A picture that somebody else makes in its own time, such as macOS the icon of a file.
typedef const void *UiPictureJob;
/// Asks for the picture `name` in `width` by `height` pixels, `scale` of them to a point. It is called while a frame is
/// made, so it only takes a note. Every job ends with `ui_picture_end` or `ui_picture_lapse`, from any thread.
typedef void (*UiPictureSource)(UiPictureJob job, const char *name, uint32_t width, uint32_t height, float scale);
typedef struct UiSourceOffer { const char *prefix; UiPictureSource ask; } UiSourceOffer;
/// `ask` answers for every picture whose name starts with `prefix`. `name` is only for the compiler.
#define UI_PICTURE_SOURCE(name, prefix, ask) UI_OFFER("ui_sources") UiSourceOffer name = { prefix, ask }
/// Whether the last frame still showed it. Ask before the work starts, and drop what scrolled away.
bool ui_picture_wanted(UiPictureJob job);
/// Shows `bitmap`, one of `ui_picture_context`. A job can give a better one later. Equal ones share their memory.
void ui_picture_give(UiPictureJob job, CGContextRef bitmap);
/// The job is done, also if it gave nothing.
void ui_picture_end(UiPictureJob job);
/// The job was dropped. The next frame that shows the picture asks again.
void ui_picture_lapse(UiPictureJob job);
/// An empty bitmap with the origin at the top left.
CGContextRef ui_picture_context(uint32_t width, uint32_t height) CF_RETURNS_RETAINED;
/// The same for a picture of `image`: in Display P3 if the image has colors outside sRGB, which the screen then shows.
CGContextRef ui_picture_context_for(CGImageRef image, uint32_t width, uint32_t height) CF_RETURNS_RETAINED;

/// Draws the first image of `source` over the whole context, for a painter that has the bytes of one.
bool ui_picture_draw(CGContextRef context, CGImageSourceRef source, uint32_t width, uint32_t height);

/// Paints the picture `name` once more, `width` by `height` pixels large, for the clipboard or another app. NULL if
/// nothing paints it. The caller releases it.
CGImageRef ui_picture_image(const char *name, uint32_t width, uint32_t height) CF_RETURNS_RETAINED;

/// The GPU draws the picture `name`, again whenever its four numbers change. `source` is Metal's language with
/// functions `pictureVertex` and `pictureFragment`; it writes opaque sRGB. The vertex function covers the target with
/// three vertices. The fragment function gets float4(width, height, a, b) as buffer 0 and float4(c, d, 0, 0) as buffer 1.
void ui_picture_shader(const char *name, const char *source, size_t length);
