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
typedef void (*Loaded)(void *, uint32_t, void *);
typedef void (*Changed)(void *, int, uint32_t, void *);
typedef void (*Done)(void *, int, void *);
typedef struct { const char *user, *host, *version, *server; Sample sample; const char *sink, *source; } Server;
typedef void (*Told)(void *, const Server *, void *);
#define PULSE(F) \
 F(void *, mainloop_new, (void)) F(void, mainloop_free, (void *)) \
 F(void *, mainloop_get_api,(void *)) F(int, mainloop_iterate,(void *, int, int *)) \
 F(void *, context_new,(void *, const char *)) F(int, context_connect,(void *, const char *, int, void *)) \
 F(int, context_get_state,(void *)) F(void, context_disconnect,(void *)) F(void, context_unref,(void *)) \
 F(void *, context_load_module,(void *,const char *,const char *,Loaded,void *)) \
 F(void *, context_unload_module,(void *,uint32_t,Done,void *)) F(void, operation_unref,(void *)) \
 F(void *, stream_new,(void *,const char *,const Sample *,void *)) F(int, stream_get_state,(void *)) \
 F(int, stream_connect_playback,(void *,const char *,const Buffer *,int,void *,void *)) \
 F(int, stream_connect_record,(void *,const char *,const Buffer *,int)) \
 F(int, stream_disconnect,(void *)) F(void, stream_unref,(void *)) \
 F(size_t, stream_readable_size,(void *)) F(int,stream_peek,(void *,const void **,size_t *)) \
 F(int, stream_drop,(void *)) F(size_t,stream_writable_size,(void *)) \
 F(int, stream_write,(void *,const void *,size_t,void (*)(void *),int64_t,int)) \
 F(void,context_set_subscribe_callback,(void *,Changed,void *)) \
 F(void *,context_subscribe,(void *,int,Done,void *)) \
 F(void *,context_get_server_info,(void *,Told,void *)) \
 F(int, context_errno,(void *))

enum { PREVIEW, DUPLEX, MICROPHONE };
enum { KEEP_LATENCY = 0, ADJUST_LATENCY = 0x2000 };

typedef struct {
    void *lib, *loop, *context, *input, *output;
    enum { OPENING, ASKING, LOADING, STREAMS, REROUTE, FAILED, DENIED, CLOSING, CLOSED } state;
    uint32_t filter;
    uint64_t mode;
    char mic[80], speaker[80];
    char first_sink[256], first_source[256];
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

static bool is_other(const char *name, const char *first, const char *own) {
    return name && strcmp(name, first) && strcmp(name, own);
}

static void told_defaults(void *context, const Server *server, void *p) {
    (void)context;
    Device *d = p;
    if (!server || d->state != STREAMS) return;
    const bool plays = d->mode == DUPLEX && is_other(server->sink, d->first_sink, d->speaker);
    if (plays || is_other(server->source, d->first_source, d->mic)) d->state = REROUTE;
}

static void ask_defaults(Device *d) {
    void *op = d->context_get_server_info(d->context, told_defaults, d);
    if (op) d->operation_unref(op);
}

static void changed(void *context, int event, uint32_t index, void *p) {
    (void)context;
    (void)index;
    Device *d = p;
    if (d->state == STREAMS && (event & 15) == 7) ask_defaults(d);
}

static void streams(Device *d) {
    const Sample mono = {3, 48000, 1};
    const Buffer played = { 9600, 3840, 1920, 960, UINT32_MAX };
    const Buffer recorded = { UINT32_MAX, UINT32_MAX, UINT32_MAX, UINT32_MAX, 960 };
    d->state = FAILED;
    if (d->mode != MICROPHONE) {
        d->output = d->stream_new(d->context, "Voice", &mono, NULL);
        if (!d->output || d->stream_connect_playback(d->output, d->mode ? d->speaker : NULL,
            &played, KEEP_LATENCY, NULL, NULL) < 0) return;
    }
    if (d->mode) {
        d->input = d->stream_new(d->context, "Voice", &mono, NULL);
        if (!d->input || d->stream_connect_record(d->input, d->mode == MICROPHONE ? NULL : d->mic, &recorded, ADJUST_LATENCY) < 0) return;
    }
    if (d->mode) {
        d->context_set_subscribe_callback(d->context, changed, d);
        void *op = d->context_subscribe(d->context, 1 << 7, NULL, NULL);
        if (op) d->operation_unref(op);
    }
    d->state = STREAMS;
}

static void loaded(void *context, uint32_t id, void *p) {
    Device *d = p;
    d->filter = id;
    if (id == UINT32_MAX) d->state = d->context_errno(context) == 1 ? DENIED : FAILED;
    else streams(d);
}

static void told_first(void *context, const Server *server, void *p) {
    Device *d = p;
    if (d->state != ASKING) return;
    snprintf(d->first_sink, sizeof d->first_sink, "%s", server && server->sink ? server->sink : "");
    snprintf(d->first_source, sizeof d->first_source, "%s", server && server->source ? server->source : "");
    if (d->mode == MICROPHONE) { streams(d); return; }
    char args[256];
    snprintf(args, sizeof args, "source_name=%s sink_name=%s aec_method=webrtc rate=48000 channels=1", d->mic, d->speaker);
    d->state = LOADING;
    void *op = d->context_load_module(context, "module-echo-cancel", args, loaded, d);
    if (op) d->operation_unref(op);
    else d->state = FAILED;
}

static void unloaded(void *context, int ok, void *p) {
    (void)context;
    (void)ok;
    ((Device *)p)->state = CLOSED;
}

void cv_voice_close(uint64_t handle) {
    Device *d = (Device *)handle;
    if (!d) return;
    if (d->context) {
        for (int i=0; i<250 && d->state==LOADING && pump(d)>=0; i++) usleep(1000);
        if (d->input) { d->stream_disconnect(d->input); d->stream_unref(d->input); }
        if (d->output) { d->stream_disconnect(d->output); d->stream_unref(d->output); }
        if (d->filter != UINT32_MAX) {
            d->state = CLOSING;
            void *op = d->context_unload_module(d->context, d->filter, unloaded, d);
            if (op) {
                d->operation_unref(op);
                for (int i=0; i<250 && d->state==CLOSING && pump(d)>=0; i++) usleep(1000);
            }
        }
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
    d->filter = UINT32_MAX;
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
        if (d->mode == PREVIEW) streams(d);
        else {
            if (d->mode == DUPLEX) snprintf(d->mic,sizeof d->mic,"codevisor_mic_%d",getpid());
            if (d->mode == DUPLEX) snprintf(d->speaker,sizeof d->speaker,"codevisor_speaker_%d",getpid());
            d->state = ASKING;
            void *op = d->context_get_server_info(d->context,told_first,d);
            if (!op) return 3;
            d->operation_unref(op);
        }
    }
    if (d->state==REROUTE) return 4;
    if (d->state==FAILED) return 3;
    if (d->state==DENIED) return 2;
    if (d->state!=STREAMS) return 0;
    int output = d->output ? d->stream_get_state(d->output) : 2;
    int input = d->input ? d->stream_get_state(d->input) : 2;
    if (output>2 || input>2) return d->context_errno(d->context)==1 ? 2 : 3;
    return output==2 && input==2;
}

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
