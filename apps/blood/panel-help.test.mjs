import { execFileSync } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const harness = String.raw`
#import <AppKit/AppKit.h>
#include <assert.h>
#include <stdint.h>

void codevisor_panel_help(uint64_t, uint64_t, const float *, uint64_t, const uint8_t *, uint64_t);
void codevisor_clear_panel_help(uint64_t);

@interface TipView : NSView
@property(nonatomic) BOOL flippedLayout;
@property(nonatomic) NSToolTipTag count;
@property(nonatomic) NSUInteger removed;
@property(nonatomic) NSRect last;
@property(nonatomic, weak) id<NSViewToolTipOwner> tip;
@property(nonatomic) NSView *contentView;
@end
@implementation TipView
- (BOOL)isFlipped { return self.flippedLayout; }
- (NSToolTipTag)addToolTipRect:(NSRect)rect owner:(id)owner userData:(void *)data {
    self.last = rect;
    self.tip = owner;
    return ++_count;
}
- (void)removeToolTip:(NSToolTipTag)tag {
    assert(tag > 0 && tag <= self.count);
    _removed++;
}
@end

void *blood_mac_nswindow(uint64_t host) { return (void *)host; }

static void publish(uint64_t host, uint64_t slot, float *area, NSString *name) {
    codevisor_panel_help(host, slot, area, 4, (const uint8_t *)name.UTF8String, strlen(name.UTF8String));
}

int main(void) {
    @autoreleasepool {
        TipView *window = [TipView new];
        TipView *view = [[TipView alloc] initWithFrame:NSMakeRect(0, 0, 480, 600)];
        window.contentView = view;
        uint64_t host = (uint64_t)(__bridge void *)window;
        float area[] = {106, 8, 56, 36};
        publish(host, 0, area, @"Bots ⌥⌘←");
        assert(NSEqualRects(view.last, NSMakeRect(106, 556, 56, 36)));
        __weak id first;
        @autoreleasepool {
            first = view.tip;
            assert([[view.tip view:view stringForToolTip:1 point:NSZeroPoint userData:NULL] isEqualToString:@"Bots ⌥⌘←"]);
            assert([[view.tip view:view stringForToolTip:2 point:NSZeroPoint userData:NULL] isEqualToString:@""]);
            publish(host, 0, area, @"Bots ⌥⌘←");
            assert(view.count == 1 && view.removed == 0);
        }
        publish(host, 0, area, @"Code ⌥⌘→");
        assert(!first && view.count == 2 && view.removed == 1);
        view.flippedLayout = YES;
        area[0] = 472;
        publish(host, 1, area, @"Hide Sidebar ⌘B");
        assert(NSEqualRects(view.last, NSMakeRect(472, 8, 8, 36)));
        area[0] = NAN;
        publish(host, 1, area, @"Hide Sidebar ⌘B");
        assert(!view.tip && view.count == 3 && view.removed == 2);
        area[0] = 7;
        publish(host, 4, area, @"Other");
        publish(host, 1, area, @"");
        assert(view.count == 3);
        publish(host, 3, area, @"Show Inspector ⌥⌘B");
        codevisor_panel_help(host, 3, NULL, 0, NULL, 0);
        assert(!view.tip && view.count == 4 && view.removed == 3);
        codevisor_clear_panel_help(host);
        codevisor_clear_panel_help(host);
        assert(view.removed == view.count);
    }
    return 0;
}
`

test(
  "macOS panel help tracks clipped button geometry and retires only its own tooltips",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "blood-panel-help-"))
    t.after(() => rm(root, { recursive: true, force: true }))
    const app = join(root, "panel-help")
    const file = fileURLToPath(new URL("./panel_help.m", import.meta.url))
    execFileSync(
      "cc",
      ["-fobjc-arc", "-framework", "AppKit", file, "-x", "objective-c", "-", "-o", app],
      { input: harness }
    )
    execFileSync(app, [], { cwd: root })
  }
)
