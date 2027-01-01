// One persistent pipeline per tile. The worker submits complete access units and
// pulls the matching picture. No desktop or audio output is ever opened.
#include <stdint.h>
#include <stdlib.h>
#include <dlfcn.h>
#include <pthread.h>
#include "../pixels.h"

typedef void *Ptr;
typedef struct { Ptr pipeline, source, sink; } Tile;
static pthread_once_t once = PTHREAD_ONCE_INIT;
static bool available;
static struct {
    int (*init)(int *, char ***, Ptr);
    Ptr (*parse)(const char *, Ptr *);
    Ptr (*element)(Ptr, const char *);
    int (*change)(Ptr, int);
    void (*unref)(Ptr);
    void (*release)(Ptr);
    void (*error_free)(Ptr);
    Ptr (*allocate)(Ptr, size_t, Ptr);
    size_t (*fill)(Ptr, size_t, const void *, size_t);
    int (*push)(Ptr, Ptr);
    Ptr (*pull)(Ptr, uint64_t);
    Ptr (*caps)(Ptr);
    Ptr (*structure)(Ptr, unsigned);
    int (*number)(Ptr, const char *, int *);
    Ptr (*buffer)(Ptr);
    size_t (*size)(Ptr);
    size_t (*extract)(Ptr, size_t, Ptr, size_t);
} gst;

static void load(void) {
    Ptr lib = dlopen("libgstapp-1.0.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return;
#define GET(key, sym) if (!(gst.key = (typeof(gst.key))dlsym(lib, #sym))) return
    GET(init, gst_init_check);
    GET(parse, gst_parse_launch);
    GET(element, gst_bin_get_by_name);
    GET(change, gst_element_set_state);
    GET(unref, gst_object_unref);
    GET(release, gst_mini_object_unref);
    GET(error_free, g_error_free);
    GET(allocate, gst_buffer_new_allocate);
    GET(fill, gst_buffer_fill);
    GET(push, gst_app_src_push_buffer);
    GET(pull, gst_app_sink_try_pull_sample);
    GET(caps, gst_sample_get_caps);
    GET(structure, gst_caps_get_structure);
    GET(number, gst_structure_get_int);
    GET(buffer, gst_sample_get_buffer);
    GET(size, gst_buffer_get_size);
    GET(extract, gst_buffer_extract);
#undef GET
    available = gst.init(NULL, NULL, NULL);
}

bool cv_tile_hardware(uint64_t handle) { (void)handle; return false; }

void cv_tile_close(uint64_t handle) {
    Tile *t = (Tile *)(uintptr_t)handle;
    if (!t) return;
    if (t->pipeline) {
        gst.change(t->pipeline, 1); // GST_STATE_NULL
        gst.unref(t->pipeline);
    }
    if (t->source) gst.unref(t->source);
    if (t->sink) gst.unref(t->sink);
    free(t);
}

uint64_t cv_tile_open(bool avc) {
    pthread_once(&once, load);
    if (!available) return 0;
    Tile *t = calloc(1, sizeof *t);
    if (!t) return 0;
    Ptr error = NULL;
    t->pipeline = gst.parse(avc ?
        "appsrc name=input is-live=true format=time do-timestamp=true "
        "caps=video/x-h264,stream-format=byte-stream,alignment=au ! "
        "avdec_h264 max-threads=1 ! videoconvert ! video/x-raw,format=RGBA ! "
        "appsink name=output sync=false max-buffers=1" :
        "appsrc name=input is-live=true format=time do-timestamp=true "
        "caps=video/x-h265,stream-format=byte-stream,alignment=au ! "
        "avdec_h265 max-threads=1 ! videoconvert ! video/x-raw,format=RGBA ! "
        "appsink name=output sync=false max-buffers=1", &error);
    if (error) { gst.error_free(error); goto failed; }
    if (!t->pipeline) goto failed;
    t->source = gst.element(t->pipeline, "input");
    t->sink = gst.element(t->pipeline, "output");
    if (t->source && t->sink && gst.change(t->pipeline, 4)) return (uintptr_t)t;
failed:
    cv_tile_close((uintptr_t)t);
    return 0;
}

uint64_t cv_tile_decode(uint64_t handle, const uint8_t *bytes, uint64_t n, uint64_t width, uint64_t height) {
    Tile *t = (Tile *)(uintptr_t)handle;
    if (!t || !n || n > 33554432 || !width || !height || width > 16384 || height > 16384) return 0;
    Ptr packet = gst.allocate(NULL, n, NULL);
    if (!packet) return 0;
    if (gst.fill(packet, 0, bytes, n) != n) { gst.release(packet); return 0; }
    if (gst.push(t->source, packet) != 0) return 0; // takes ownership
    Ptr sample = gst.pull(t->sink, 500000000);
    if (!sample) return 0;
    Ptr caps = gst.caps(sample);
    Ptr format = caps ? gst.structure(caps, 0) : NULL;
    Ptr picture = gst.buffer(sample);
    int w, h;
    size_t length = width * height * 4;
    Image *image = format && picture && gst.number(format, "width", &w) && gst.number(format, "height", &h) &&
        w == (int)width && h == (int)height && gst.size(picture) == length ? image_new(width, height) : NULL;
    if (image && gst.extract(picture, 0, image->rgba, length) != length) { free(image); image = NULL; }
    gst.release(sample);
    return (uintptr_t)image;
}

bool cv_tile_byte_stream(void) { return true; }
