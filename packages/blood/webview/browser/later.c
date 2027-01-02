#include "page.h"

#include <stdatomic.h>
#include <stdlib.h>

#include "include/capi/cef_task_capi.h"

// Chromium frees it when it has run, or when it never will any more.
typedef struct { cef_task_t task; atomic_int references; Work *work; void *context; } Later;

static void CEF_CALLBACK kept(cef_base_ref_counted_t *self) { atomic_fetch_add(&((Later *)self)->references, 1); }
static int CEF_CALLBACK dropped(cef_base_ref_counted_t *self) {
    if (atomic_fetch_sub(&((Later *)self)->references, 1) != 1) return 0;
    free(self);
    return 1;
}
static int CEF_CALLBACK is_last(cef_base_ref_counted_t *self) { return atomic_load(&((Later *)self)->references) == 1; }
static void CEF_CALLBACK run(cef_task_t *self) {
    const Later *l = (Later *)self;
    l->work(l->context);
}
void later_by(int64_t ms, Work *work, void *context) {
    Later *l = calloc(1, sizeof *l);
    if (!l) return;
    *l = (Later){.task = {.base = {sizeof l->task, kept, dropped, is_last, is_alive}, .execute = run}, .work = work, .context = context};
    atomic_init(&l->references, 1);
    if (ms > 0) cef_post_delayed_task(TID_UI, &l->task, ms);
    else cef_post_task(TID_UI, &l->task);
}
void later(Work *work, void *context) { later_by(0, work, context); }
