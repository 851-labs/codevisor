#define _DEFAULT_SOURCE
#include <dlfcn.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

typedef struct { int format; uint32_t rate; uint8_t channels; } Sample;
typedef struct { uint32_t max, length, prebuffer, minimum, fragment; } Buffer;
typedef void (*Changed)(void *, int, uint32_t, void *);
typedef void (*Done)(void *, int, void *);
typedef struct { const char *user, *host, *version, *server; Sample sample; const char *sink, *source; } Server;
typedef void (*Told)(void *, const Server *, void *);
typedef struct {
    const char *name; uint32_t index; const char *description; Sample sample; int32_t channels[33]; uint32_t module;
    uint32_t volume[33]; int mute; uint32_t monitor; const char *monitor_name; uint64_t latency; const char *driver;
    int flags; void *properties;
} Info;
typedef void (*ToldDevice)(void *, const Info *, int, void *);
#define PULSE(F) \
 F(void *, mainloop_new, (void)) F(void, mainloop_free, (void *)) \
 F(void *, mainloop_get_api,(void *)) F(int, mainloop_iterate,(void *, int, int *)) \
 F(void *, context_new,(void *, const char *)) F(int, context_connect,(void *, const char *, int, void *)) \
 F(int, context_get_state,(void *)) F(void, context_disconnect,(void *)) F(void, context_unref,(void *)) \
 F(void, operation_unref,(void *)) F(const char *, proplist_gets,(void *,const char *)) \
 F(void *, context_get_source_info_by_name,(void *,const char *,ToldDevice,void *)) \
 F(void *, context_get_sink_info_by_name,(void *,const char *,ToldDevice,void *)) \
 F(void *, stream_new,(void *,const char *,const Sample *,void *)) F(int, stream_get_state,(void *)) \
 F(int, stream_connect_playback,(void *,const char *,const Buffer *,int,void *,void *)) \
 F(int, stream_connect_record,(void *,const char *,const Buffer *,int)) \
 F(const char *, stream_get_device_name,(void *)) F(int, stream_disconnect,(void *)) F(void, stream_unref,(void *)) \
 F(size_t, stream_readable_size,(void *)) F(int,stream_peek,(void *,const void **,size_t *)) \
 F(int, stream_drop,(void *)) F(size_t,stream_writable_size,(void *)) \
 F(int, stream_write,(void *,const void *,size_t,void (*)(void *),int64_t,int)) \
 F(void,context_set_subscribe_callback,(void *,Changed,void *)) \
 F(void *,context_subscribe,(void *,int,Done,void *)) \
 F(void *,context_get_server_info,(void *,Told,void *)) \
 F(int, context_errno,(void *))

enum { KEEP_LATENCY = 0, ADJUST_LATENCY = 0x2000 };

typedef struct {
    void *lib, *loop, *context, *input, *output;
    enum { OPENING, ASKING, STREAMS, LOOKING, MOVING, REROUTE, FAILED } state;
    struct timespec moving_since;
    uint64_t mode;
    char sink[256], source[256];
    char canceller[256];
    bool cancels_echo;
    const uint8_t *data;
    size_t available;
    size_t copied;
    uint8_t frame[1920];
#define FIELD(result,name,args) result (*name) args;
    PULSE(FIELD)
#undef FIELD
} Device;

static int pump(Device *d) {
    for (int i = 0; i < 16; i++) {
        int r = d->mainloop_iterate(d->loop, 0, NULL);
        if (r <= 0) return r;
    }
    return 1;
}

static void changed(void *context, int event, uint32_t index, void *p);

static void streams(Device *d) {
    const Sample mono = {3, 48000, 1};
    const Buffer played = { 9600, 3840, 1920, 960, UINT32_MAX };
    const Buffer recorded = { UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, 960 };
    d->state = FAILED;
    d->output = d->stream_new(d->context, "Voice", &mono, NULL);
    if (!d->output || d->stream_connect_playback(d->output, NULL,
        &played, KEEP_LATENCY, NULL, NULL) < 0) return;
    if (d->mode) {
        d->input = d->stream_new(d->context, "Voice", &mono, NULL);
        if (!d->input || d->stream_connect_record(d->input, NULL, &recorded, ADJUST_LATENCY) < 0) return;
    }
    if (d->mode) {
        d->context_set_subscribe_callback(d->context, changed, d);
        void *op = d->context_subscribe(d->context, 1 << 7, NULL, NULL);
        if (op) d->operation_unref(op);
    }
    d->state = STREAMS;
}

static const char *canceller_of(Device *d, const Info *info) {
    static const char canceller[] = "echo-cancel-";
    const char *group = d->proplist_gets(info->properties, "node.group");
    return group && !strncmp(group, canceller, sizeof canceller - 1) ? group : "";
}

static void await(Device *d, void *op) {
    if (op) d->operation_unref(op);
    else d->state = FAILED;
}

static bool is_asking(const Device *d) { return d->state == ASKING || d->state == LOOKING; }

static void ask_defaults(Device *d);

static void told_sink(void *context, const Info *info, int end, void *p) {
    (void)context;
    Device *d = p;
    if (!is_asking(d)) return;
    if (info) d->cancels_echo = d->canceller[0] && !strcmp(canceller_of(d, info), d->canceller);
    else if (end <= 0) d->state = d->state == LOOKING ? REROUTE : FAILED;
    else if (d->state == ASKING) streams(d);
    else {
        d->state = d->cancels_echo ? REROUTE : MOVING;
        ask_defaults(d);
    }
}

static void told_source(void *context, const Info *info, int end, void *p) {
    Device *d = p;
    if (!is_asking(d)) return;
    if (info) snprintf(d->canceller, sizeof d->canceller, "%s", canceller_of(d, info));
    else if (end > 0) await(d, d->context_get_sink_info_by_name(context, d->sink, told_sink, d));
    else d->state = d->state == LOOKING ? REROUTE : FAILED;
}

static void look_at(Device *d, const Server *server) {
    snprintf(d->sink, sizeof d->sink, "%s", server->sink);
    snprintf(d->source, sizeof d->source, "%s", server->source);
    await(d, d->context_get_source_info_by_name(d->context, d->source, told_source, d));
}

static void told_first(void *context, const Server *server, void *p) {
    (void)context;
    Device *d = p;
    if (d->state != ASKING) return;
    if (!server || !server->sink || !server->source) d->state = FAILED;
    else look_at(d, server);
}

static void told_defaults(void *context, const Server *server, void *p) {
    (void)context;
    Device *d = p;
    if (!server || (d->state != STREAMS && d->state != MOVING)) return;
    if (!server->sink || !server->source) { d->state = REROUTE; return; }
    if (!strcmp(server->sink, d->sink) && !strcmp(server->source, d->source)) return;
    d->state = d->cancels_echo ? REROUTE : LOOKING;
    if (d->state == REROUTE) return;
    clock_gettime(CLOCK_MONOTONIC, &d->moving_since);
    look_at(d, server);
}

static void ask_defaults(Device *d) {
    void *op = d->context_get_server_info(d->context, told_defaults, d);
    if (op) d->operation_unref(op);
}

static void changed(void *context, int event, uint32_t index, void *p) {
    (void)context;
    (void)index;
    Device *d = p;
    if ((d->state == STREAMS || d->state == MOVING) && (event & 15) == 7) ask_defaults(d);
}

static bool is_on(Device *d, void *stream, const char *device) {
    const char *name = stream ? d->stream_get_device_name(stream) : device;
    return name && !strcmp(name, device);
}

static void follow(Device *d) {
    enum { LONGEST_MOVE_MS = 1000 };
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    const int64_t ms = (now.tv_sec - d->moving_since.tv_sec) * 1000 + (now.tv_nsec - d->moving_since.tv_nsec) / 1000000;
    if (is_on(d, d->output, d->sink) && is_on(d, d->input, d->source)) d->state = STREAMS;
    else if (ms > LONGEST_MOVE_MS) d->state = REROUTE;
}

void cv_voice_close(uint64_t handle) {
    Device *d = (Device *)handle;
    if (!d) return;
    if (d->context) {
        if (d->input) { d->stream_disconnect(d->input); d->stream_unref(d->input); }
        if (d->output) { d->stream_disconnect(d->output); d->stream_unref(d->output); }
        d->context_disconnect(d->context);
        d->context_unref(d->context);
    }
    if (d->loop) d->mainloop_free(d->loop);
    if (d->lib) dlclose(d->lib);
    free(d);
}

void cv_voice_permissions(void) {}
void cv_voice_sound_settings(void) {}

uint64_t cv_voice_open(uint64_t duplex) {
    Device *d = calloc(1, sizeof(*d));
    if (!d) return 0;
    d->mode = duplex;
    d->lib = dlopen("libpulse.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!d->lib) goto fail;
#define LOAD(result,name,args) if (!(d->name = dlsym(d->lib,"pa_" #name))) goto fail;
    PULSE(LOAD)
#undef LOAD
    d->loop = d->mainloop_new();
    if (!d->loop) goto fail;
    d->context = d->context_new(d->mainloop_get_api(d->loop),"Codevisor");
    if (!d->context || d->context_connect(d->context, NULL, 1, NULL)<0) goto fail;
    return (uint64_t)d;
fail:
    cv_voice_close((uint64_t)d);
    return 0;
}

uint64_t cv_voice_status(uint64_t handle) {
    Device *d = (Device *)handle;
    if (!d || pump(d)<0) return 3;
    int state = d->context_get_state(d->context);
    if (state>4) return d->context_errno(d->context)==1 ? 2 : 3;
    if (state==4 && d->state==OPENING) {
        if (!d->mode) streams(d);
        else {
            d->state = ASKING;
            await(d, d->context_get_server_info(d->context,told_first,d));
        }
    }
    if (d->state==MOVING) follow(d);
    if (d->state==REROUTE) return 4;
    if (d->state==FAILED) return 3;
    if (d->state!=STREAMS && d->state!=LOOKING && d->state!=MOVING) return 0;
    int output = d->stream_get_state(d->output);
    int input = d->input ? d->stream_get_state(d->input) : 2;
    if (output>2 || input>2) return d->context_errno(d->context)==1 ? 2 : 3;
    return output==2 && input==2;
}

uint64_t cv_voice_cancels_echo(uint64_t handle) { return handle && ((Device *)handle)->cancels_echo; }

uint64_t cv_voice_read(uint64_t handle, uint8_t *out, uint64_t n) {
    Device *d = (Device *)handle;
    if (!d || !d->input || n!=sizeof d->frame) return 0;
    while (d->copied<n) {
        if (!d->available) {
            if (!d->stream_readable_size(d->input)) return 0;
            const void *data = NULL;
            if (d->stream_peek(d->input,&data,&d->available)<0 || !d->available) return 0;
            d->data = data;
        }
        size_t size = n-d->copied < d->available ? n-d->copied : d->available;
        if (d->data) {
            memcpy(d->frame+d->copied,d->data,size);
            d->data += size;
        } else memset(d->frame+d->copied,0,size);
        d->copied += size;
        d->available -= size;
        if (!d->available) d->stream_drop(d->input);
    }
    memcpy(out,d->frame,n);
    d->copied = 0;
    return n;
}

uint64_t cv_voice_write(uint64_t handle, const uint8_t *bytes, uint64_t n) {
    Device *d = (Device *)handle;
    if (!d || !d->output || !n || n>1920 || n%2 || d->stream_writable_size(d->output)<n) return 0;
    return d->stream_write(d->output,bytes,n,NULL,0,0)==0 ? n : 0;
}
