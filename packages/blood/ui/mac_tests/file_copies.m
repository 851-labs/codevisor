// What another app may do with the files that are dragged out of a window.
// Clang asks this only of files that others include.
#pragma clang diagnostic ignored "-Wnullability-completeness"
#include "shell_mac.m"
#include "harness.h"

int main(void) {
    @autoreleasepool {
        NSDraggingSession *none = nil;
        UiDragSource *source = drag_source();
        source.files = @[ @"/tmp/lamp.txt" ];
        source.movable = false;
        NSDragOperation out = [source draggingSession:none sourceOperationMaskForDraggingContext:NSDraggingContextOutsideApplication];
        CHECK(out == NSDragOperationCopy, "the Finder may take %lx, and with a link it makes an alias", (unsigned long)out);
        NSDragOperation within = [source draggingSession:none sourceOperationMaskForDraggingContext:NSDraggingContextWithinApplication];
        CHECK(within == (NSDragOperationCopy | NSDragOperationLink), "%lx", (unsigned long)within);
        source.movable = true;
        out = [source draggingSession:none sourceOperationMaskForDraggingContext:NSDraggingContextOutsideApplication];
        CHECK((out & NSDragOperationMove) && (out & NSDragOperationCopy), "%lx", (unsigned long)out);
        puts("ok");
    }
    return 0;
}
