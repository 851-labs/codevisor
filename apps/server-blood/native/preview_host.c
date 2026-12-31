#include <stdint.h>

enum { DRAWN = 0, UNREADABLE = 1, UNAVAILABLE = 2 };

#ifdef __APPLE__

#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>
#include <dlfcn.h>
#include <math.h>
#include <objc/message.h>
#include <objc/runtime.h>
#include <string.h>

enum { COLOR_BITS = 8 };
static const char APPKIT[] = "/System/Library/Frameworks/AppKit.framework/AppKit";

static CFURLRef url_of(const char *path) {
  return CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)path, (CFIndex)strlen(path), false);
}

static double fitting_scale(CGSize size, uint32_t edge) {
  double longest = fmax(size.width, size.height);
  return longest > edge ? edge / longest : 1;
}

static CGContextRef canvas_of(double width, double height) {
  CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGContextRef canvas = CGBitmapContextCreate(NULL, (size_t)fmax(1, width), (size_t)fmax(1, height), COLOR_BITS, 0, colors, kCGImageAlphaPremultipliedLast);
  CGColorSpaceRelease(colors);
  return canvas;
}

static int32_t save_image(CGImageRef image, const char *output) {
  if (image == NULL) return UNREADABLE;
  CFURLRef url = url_of(output);
  CGImageDestinationRef file = CGImageDestinationCreateWithURL(url, CFSTR("public.png"), 1, NULL);
  bool saved = false;
  if (file != NULL) {
    CGImageDestinationAddImage(file, image, NULL);
    saved = CGImageDestinationFinalize(file);
    CFRelease(file);
  }
  CFRelease(url);
  CGImageRelease(image);
  return saved ? DRAWN : UNREADABLE;
}

static int32_t save_canvas(CGContextRef canvas, const char *output) { return save_image(CGBitmapContextCreateImage(canvas), output); }

static CGSize shown_size(CGPDFPageRef page) {
  CGSize size = CGPDFPageGetBoxRect(page, kCGPDFCropBox).size;
  bool is_sideways = CGPDFPageGetRotationAngle(page) % 180 != 0;
  return is_sideways ? CGSizeMake(size.height, size.width) : size;
}

static int32_t draw_page(CGPDFPageRef page, const char *output, uint32_t edge) {
  CGSize size = shown_size(page);
  double scale = fitting_scale(size, edge);
  CGContextRef canvas = canvas_of(ceil(size.width * scale), ceil(size.height * scale));
  if (canvas == NULL) return UNREADABLE;
  CGContextSetRGBFillColor(canvas, 1, 1, 1, 1);
  CGContextFillRect(canvas, CGRectInfinite);
  CGContextScaleCTM(canvas, scale, scale);
  CGRect whole = CGRectMake(0, 0, size.width, size.height);
  CGContextConcatCTM(canvas, CGPDFPageGetDrawingTransform(page, kCGPDFCropBox, whole, 0, true));
  CGContextDrawPDFPage(canvas, page);
  int32_t outcome = save_canvas(canvas, output);
  CGContextRelease(canvas);
  return outcome;
}

int32_t codevisor_preview_pdf(const char *path, const char *output, uint32_t edge) {
  CFURLRef url = url_of(path);
  CGPDFDocumentRef document = CGPDFDocumentCreateWithURL(url);
  CFRelease(url);
  if (document == NULL) return UNREADABLE;
  CGPDFPageRef page = CGPDFDocumentGetPage(document, 1);
  int32_t outcome = page == NULL ? UNREADABLE : draw_page(page, output, edge);
  CGPDFDocumentRelease(document);
  return outcome;
}

static CFDictionaryRef thumbnail_options(uint32_t edge) {
  int32_t longest = (int32_t)edge;
  CFNumberRef size = CFNumberCreate(NULL, kCFNumberSInt32Type, &longest);
  const void *names[] = {kCGImageSourceThumbnailMaxPixelSize, kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform};
  const void *values[] = {size, kCFBooleanTrue, kCFBooleanTrue};
  CFDictionaryRef options = CFDictionaryCreate(NULL, names, values, 3, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  CFRelease(size);
  return options;
}

int32_t codevisor_preview_picture(const char *path, const char *output, uint32_t edge) {
  CFURLRef url = url_of(path);
  CGImageSourceRef source = CGImageSourceCreateWithURL(url, NULL);
  CFRelease(url);
  if (source == NULL) return UNREADABLE;
  CFDictionaryRef options = thumbnail_options(edge);
  CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, options);
  CFRelease(options);
  CFRelease(source);
  return save_image(image, output);
}

typedef id (*object_call)(id, SEL);
typedef id (*text_call)(id, SEL, const char *);
typedef id (*object_with_object_call)(id, SEL, id);
typedef CGSize (*size_call)(id, SEL);
typedef CGImageRef (*image_call)(id, SEL, CGRect *, id, id);

static id picture_at(const char *path) {
  if (dlopen(APPKIT, RTLD_LAZY) == NULL) return NULL;
  id text = ((text_call)objc_msgSend)((id)objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), path);
  id blank = ((object_call)objc_msgSend)((id)objc_getClass("NSImage"), sel_registerName("alloc"));
  if (text == NULL || blank == NULL) return NULL;
  return ((object_with_object_call)objc_msgSend)(blank, sel_registerName("initWithContentsOfFile:"), text);
}

int32_t codevisor_preview_vector(const char *path, const char *output, uint32_t edge, uint32_t grows) {
  id picture = picture_at(path);
  if (picture == NULL) return UNREADABLE;
  CGSize size = ((size_call)objc_msgSend)(picture, sel_registerName("size"));
  if (size.width <= 0 || size.height <= 0) return UNREADABLE;
  double scale = grows ? edge / fmax(size.width, size.height) : fitting_scale(size, edge);
  CGContextRef canvas = canvas_of(round(size.width * scale), round(size.height * scale));
  if (canvas == NULL) return UNREADABLE;
  CGRect whole = CGRectMake(0, 0, (double)CGBitmapContextGetWidth(canvas), (double)CGBitmapContextGetHeight(canvas));
  CGImageRef image = ((image_call)objc_msgSend)(picture, sel_registerName("CGImageForProposedRect:context:hints:"), &whole, NULL, NULL);
  int32_t outcome = UNREADABLE;
  if (image != NULL) {
    CGContextDrawImage(canvas, whole, image);
    outcome = save_canvas(canvas, output);
  }
  CGContextRelease(canvas);
  return outcome;
}

#else

int32_t codevisor_preview_pdf(const char *path, const char *output, uint32_t edge) { return UNAVAILABLE; }

int32_t codevisor_preview_picture(const char *path, const char *output, uint32_t edge) { return UNAVAILABLE; }

int32_t codevisor_preview_vector(const char *path, const char *output, uint32_t edge, uint32_t grows) { return UNAVAILABLE; }

#endif
