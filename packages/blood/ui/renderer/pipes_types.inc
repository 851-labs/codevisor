// What pipes.inc keeps in Gpu. Included by renderer.c.

typedef enum {
    PIPE_QUAD, PIPE_PLAIN, PIPE_PLAIN_OVER, PIPE_TRI, PIPE_GLYPH, PIPE_GLYPH_COLOR, PIPE_GLYPH_LESS, PIPE_STROKE, PIPE_IMAGE, PIPE_BLUR_FIRST, PIPE_BLUR, PIPE_LOOK,
    PIPE_GLASS, PIPE_EDGE, PIPE_EDGE_LESS, PIPE_FILM_FIRST, PIPE_FILM, PIPE_FILM_WIDE, PIPE_SHOW, PIPE_GLASS_SINGLE,
    PIPE_FINE_BLUR_FIRST, PIPE_FINE_BLUR, PIPE_COUNT
} Pipe;

typedef struct {
    enum { PIPE_UNASKED, PIPE_IN_WORK, PIPE_MADE } state;
    WGPURenderPipeline it; // It is null when it is made, if that failed.
} PipeSlot;

#ifdef _WIN32
typedef struct { PipeSlot slots[PIPE_COUNT]; } Pipes;
#else
#include <malloc.h>
#include <pthread.h>
#define PIPE_MAKERS 4u
typedef struct {
    PipeSlot        slots[PIPE_COUNT];
    pthread_mutex_t lock; // of the slots
    pthread_cond_t  made;
    pthread_t       makers[PIPE_MAKERS];
    uint32_t        maker_n;
    _Atomic uint32_t at_work; // of the makers
    _Atomic bool    enough; // The makers start no other one.
} Pipes;
#endif
