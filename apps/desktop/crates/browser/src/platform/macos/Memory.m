#import <Foundation/Foundation.h>

void *cvb_memory_start(void *context, void (*notify)(void *, bool), void (*destroy)(void *)) {
    dispatch_source_t source = dispatch_source_create(
        DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
        DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL, dispatch_get_main_queue());
    if (!source) {
        destroy(context);
        return NULL;
    }
    __weak dispatch_source_t weak = source;
    dispatch_source_set_event_handler(source, ^{
        dispatch_source_t live = weak;
        if (live) notify(context, (dispatch_source_get_data(live) & DISPATCH_MEMORYPRESSURE_CRITICAL) != 0);
    });
    dispatch_source_set_cancel_handler(source, ^{ destroy(context); });
    dispatch_resume(source);
    return (__bridge_retained void *)source;
}

void cvb_memory_stop(void *handle) {
    if (!handle) return;
    dispatch_source_t source = (__bridge_transfer dispatch_source_t)handle;
    dispatch_source_cancel(source);
}
