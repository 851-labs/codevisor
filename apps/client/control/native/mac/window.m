#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include "window.h"

@protocol CVWindowOwner
@property(nonatomic, readonly) uint64_t shellHandle;
@end

static NSWindow *owned(uint64_t host) {
    for (NSWindow *w in NSApp.windows) {
        id<CVWindowOwner> owner = (id)w.delegate;
        if (host && [w.delegate respondsToSelector:@selector(shellHandle)] && owner.shellHandle == host) return w;
    }
    return nil;
}

static char transition;
static void finish(NSWindow *w, id token) {
    if (objc_getAssociatedObject(w, &transition) != token) return;
    [[NSNotificationCenter defaultCenter] removeObserver:token];
    objc_setAssociatedObject(w, &transition, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

uint64_t cv_control_query(uint64_t host) { return host; }
void cv_control_cancel(uint64_t cookie) { (void)cookie; }

uint64_t cv_control_read(uint64_t host, uint64_t cookie, double *out, uint64_t count) {
    NSWindow *w = owned(host);
    if (cookie != host || !w || count != FIELDS) return UNAVAILABLE;
    out[LEFT] = w.frame.origin.x;
    out[TOP] = w.frame.origin.y;
    out[WIDTH] = w.frame.size.width;
    out[HEIGHT] = w.frame.size.height;
    out[ACTIVE] = w.isKeyWindow;
    out[HIDDEN_WINDOW] = w.isMiniaturized;
    out[FULL] = (w.styleMask & NSWindowStyleMaskFullScreen) != 0;
    out[SHEET] = w.attachedSheet != nil || NSApp.modalWindow != nil;
    out[ANIMATING] = objc_getAssociatedObject(w, &transition) != nil;
    return OK_WINDOW;
}

uint64_t cv_control_apply(uint64_t host, uint64_t action, double *f, uint64_t count) {
    NSWindow *w = owned(host);
    if (!w || count != 4 || w.attachedSheet || NSApp.modalWindow) return UNAVAILABLE;
    switch (action) {
        case FOCUS:
        case RESTORE:
            if (w.isMiniaturized) [w deminiaturize:nil];
            if (action == FOCUS) {
                [NSApp activateIgnoringOtherApps:YES];
                [w makeKeyAndOrderFront:nil];
            }
            break;
        case MINIMIZE: [w miniaturize:nil]; break;
        case FRAME: {
            NSSize min = [w frameRectForContentRect:(NSRect){NSZeroPoint, w.contentMinSize}].size;
            f[WIDTH] = fmax(f[WIDTH], fmax(w.minSize.width, min.width));
            f[HEIGHT] = fmax(f[HEIGHT], fmax(w.minSize.height, min.height));
            NSRect frame = NSMakeRect(f[LEFT], f[TOP], f[WIDTH], f[HEIGHT]);
            for (NSScreen *screen in NSScreen.screens) {
                if (!NSContainsRect(screen.visibleFrame, frame)) continue;
                [w setFrame:frame display:YES];
                return OK_WINDOW;
            }
            return OUTSIDE;
        }
        case ENTER_FULL:
        case EXIT_FULL: {
            NSNotificationName name = action == ENTER_FULL ? NSWindowDidEnterFullScreenNotification :
                                                             NSWindowDidExitFullScreenNotification;
            __weak NSWindow *weak = w;
            id token = [[NSNotificationCenter defaultCenter] addObserverForName:name object:w queue:nil
                usingBlock:^(NSNotification *note) {
                    NSWindow *window = note.object;
                    finish(window, objc_getAssociatedObject(window, &transition));
                }];
            objc_setAssociatedObject(w, &transition, token, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
                if (weak) finish(weak, token);
                else [[NSNotificationCenter defaultCenter] removeObserver:token];
            });
            [w toggleFullScreen:nil];
            break;
        }
        default: return UNAVAILABLE;
    }
    return OK_WINDOW;
}
