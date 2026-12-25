#import "Browser.h"

static NSMapTable<WKWebView *, CVBWebView *> *views;
static id clicks;

void CVBTrackClicks(CVBWebView *owner) {
    if (!views) views = [NSMapTable weakToWeakObjectsMapTable];
    [views setObject:owner forKey:owner.web];
    if (clicks) return;
    clicks = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown
        handler:^NSEvent *(NSEvent *event) {
            NSView *content = event.window.contentView;
            NSPoint point = [content.superview convertPoint:event.locationInWindow fromView:nil];
            for (NSView *hit = [content hitTest:point]; hit; hit = hit.superview) {
                if (![hit isKindOfClass:WKWebView.class]) continue;
                CVBWebView *target = [views objectForKey:(WKWebView *)hit];
                if (target.context && !target.web.isHiddenOrHasHiddenAncestor) cvb_page_pressed(target.context);
                break;
            }
            return event;
        }];
}

void CVBStopTrackingClicks(CVBWebView *owner) {
    [views removeObjectForKey:owner.web];
    if (!views.count && clicks) {
        [NSEvent removeMonitor:clicks];
        clicks = nil;
        views = nil;
    }
}
