#define BLOOD_TERMINAL_INTERNAL
#import "terminal_surface.h"
#import <Carbon/Carbon.h>
#include <math.h>

static const NSEventModifierFlags shortcutFlags = NSEventModifierFlagShift | NSEventModifierFlagControl |
    NSEventModifierFlagOption | NSEventModifierFlagCommand;

ghostty_input_mods_e BloodTerminalModifiers(NSEventModifierFlags flags) {
    unsigned mods = GHOSTTY_MODS_NONE;
    if (flags & NSEventModifierFlagShift) mods |= GHOSTTY_MODS_SHIFT;
    if (flags & NSEventModifierFlagControl) mods |= GHOSTTY_MODS_CTRL;
    if (flags & NSEventModifierFlagOption) mods |= GHOSTTY_MODS_ALT;
    if (flags & NSEventModifierFlagCommand) mods |= GHOSTTY_MODS_SUPER;
    if (flags & NSEventModifierFlagCapsLock) mods |= GHOSTTY_MODS_CAPS;
    if (flags & NX_DEVICERSHIFTKEYMASK) mods |= GHOSTTY_MODS_SHIFT_RIGHT;
    if (flags & NX_DEVICERCTLKEYMASK) mods |= GHOSTTY_MODS_CTRL_RIGHT;
    if (flags & NX_DEVICERALTKEYMASK) mods |= GHOSTTY_MODS_ALT_RIGHT;
    if (flags & NX_DEVICERCMDKEYMASK) mods |= GHOSTTY_MODS_SUPER_RIGHT;
    return (ghostty_input_mods_e)mods;
}

static NSEvent *translationEvent(ghostty_surface_t surface, NSEvent *event) {
    NSEventModifierFlags flags = event.modifierFlags;
    ghostty_input_mods_e mods = ghostty_surface_key_translation_mods(surface, BloodTerminalModifiers(flags));
    flags &= ~shortcutFlags;
    if (mods & GHOSTTY_MODS_SHIFT) flags |= NSEventModifierFlagShift;
    if (mods & GHOSTTY_MODS_CTRL) flags |= NSEventModifierFlagControl;
    if (mods & GHOSTTY_MODS_ALT) flags |= NSEventModifierFlagOption;
    if (mods & GHOSTTY_MODS_SUPER) flags |= NSEventModifierFlagCommand;
    if (flags == event.modifierFlags) return event;

    return [NSEvent keyEventWithType:event.type location:event.locationInWindow modifierFlags:flags
        timestamp:event.timestamp windowNumber:event.windowNumber context:nil
        characters:[event charactersByApplyingModifiers:flags] ?: @""
        charactersIgnoringModifiers:event.charactersIgnoringModifiers ?: @""
        isARepeat:event.isARepeat keyCode:event.keyCode] ?: event;
}

static uint32_t firstScalar(NSString *string) {
    if (!string.length) return 0;
    unichar first = [string characterAtIndex:0];
    if (!CFStringIsSurrogateHighCharacter(first)) return first;
    if (string.length < 2) return 0;
    unichar second = [string characterAtIndex:1];
    if (!CFStringIsSurrogateLowCharacter(second)) return 0;
    return CFStringGetLongCharacterForSurrogatePair(first, second);
}

static ghostty_input_key_s terminalKey(NSEvent *event, NSEvent *translation, ghostty_input_action_e action) {
    const unsigned consumed = GHOSTTY_MODS_SHIFT | GHOSTTY_MODS_ALT | GHOSTTY_MODS_CAPS |
        GHOSTTY_MODS_SHIFT_RIGHT | GHOSTTY_MODS_ALT_RIGHT;
    ghostty_input_key_s key = {
        .action = action,
        .mods = BloodTerminalModifiers(event.modifierFlags),
        .consumed_mods = (ghostty_input_mods_e)(BloodTerminalModifiers(translation.modifierFlags) & consumed),
        .keycode = event.keyCode
    };
    if (event.type != NSEventTypeFlagsChanged) {
        key.unshifted_codepoint = firstScalar([event charactersByApplyingModifiers:0]);
    }
    return key;
}

static BOOL controlText(NSString *text) {
    if (text.length != 1) return NO;
    unichar ch = [text characterAtIndex:0];
    return ch < 0x20 || ch == 0x7F;
}

static NSString *keyText(NSEvent *event, NSString *text) {
    if (controlText(text)) {
        text = [event charactersByApplyingModifiers:event.modifierFlags & ~NSEventModifierFlagControl];
    }
    if (!text.length || controlText(text)) return nil;
    unichar ch = [text characterAtIndex:0];
    if (text.length == 1 && ch >= 0xF700 && ch <= 0xF8FF) return nil;
    return text;
}

static BOOL hostShortcut(NSEvent *event) {
    NSEventModifierFlags flags = event.modifierFlags & shortcutFlags;
    if ((flags & ~NSEventModifierFlagShift) != NSEventModifierFlagControl) return NO;
    if (event.keyCode == kVK_Tab) return YES;
    NSString *key = [event charactersByApplyingModifiers:0].lowercaseString;
    return flags == NSEventModifierFlagControl && [key isEqual:@"g"];
}

static BOOL arrowAfterCommit(NSEvent *event) {
    switch (event.keyCode) {
        case kVK_LeftArrow: return (event.modifierFlags & shortcutFlags) != 0;
        case kVK_RightArrow:
        case kVK_DownArrow:
        case kVK_UpArrow: return YES;
        default: return NO;
    }
}

static NSEventModifierFlags modifierMask(unsigned short keyCode) {
    switch (keyCode) {
        case kVK_CapsLock: return NSEventModifierFlagCapsLock;
        case kVK_Shift: return NX_DEVICELSHIFTKEYMASK;
        case kVK_RightShift: return NX_DEVICERSHIFTKEYMASK;
        case kVK_Control: return NX_DEVICELCTLKEYMASK;
        case kVK_RightControl: return NX_DEVICERCTLKEYMASK;
        case kVK_Option: return NX_DEVICELALTKEYMASK;
        case kVK_RightOption: return NX_DEVICERALTKEYMASK;
        default: return 0;
    }
}

static NSString *plainText(id value) {
    if ([value isKindOfClass:NSAttributedString.class]) return [(NSAttributedString *)value string];
    if ([value isKindOfClass:NSString.class]) return value;
    return nil;
}

static NSString *selectionText(ghostty_surface_t surface, NSRangePointer range) {
    ghostty_text_s selection = {0};
    if (!surface || !ghostty_surface_read_selection(surface, &selection)) return nil;
    NSString *text = [[NSString alloc] initWithBytes:selection.text length:selection.text_len
        encoding:NSUTF8StringEncoding];
    if (range) *range = NSMakeRange(selection.offset_start, text.length);
    ghostty_surface_free_text(surface, &selection);
    return text;
}

@implementation BloodTerminalKeyboard {
    __weak BloodTerminalSurface *_view;
    BloodGhostty *_terminal;
    NSMutableIndexSet *_pressed;
    NSAttributedString *_marked;
    NSRange _selection;
    NSMutableArray<NSString *> *_commits;
    BOOL _command;
}

- (instancetype)initWithView:(BloodTerminalSurface *)view terminal:(BloodGhostty *)terminal {
    if (!(self = [super init])) return nil;
    _view = view;
    _terminal = terminal;
    _pressed = [NSMutableIndexSet indexSet];
    return self;
}

- (void)reset {
    [_pressed removeAllIndexes];
    [self discardPreedit];
}

- (void)discardPreedit {
    if (!self.hasMarkedText) return;
    [self unmarkText];
    [_view.inputContext discardMarkedText];
}

- (BOOL)interpreting {
    return _commits != nil;
}

- (BOOL)performKeyEquivalent:(NSEvent *)event {
    NSEventModifierFlags flags = event.modifierFlags & shortcutFlags;
    NSString *key = event.charactersIgnoringModifiers.lowercaseString;
    if (flags == NSEventModifierFlagControl && ([key isEqual:@"/"] || event.keyCode == kVK_Return)) {
        return [self handleKeyDown:event];
    }
    if (flags != NSEventModifierFlagCommand) return NO;
    if ([key isEqual:@"c"]) {
        [self copySelection];
    } else if ([key isEqual:@"v"]) {
        [self pasteClipboard];
    } else if ([key isEqual:@"a"]) {
        const char action[] = "select_all";
        ghostty_surface_binding_action(_terminal.surface, action, sizeof(action) - 1);
    } else {
        return NO;
    }
    return YES;
}

- (void)copySelection {
    NSString *text = selectionText(_terminal.surface, NULL);
    if (!text.length) return;
    NSPasteboard *clipboard = NSPasteboard.generalPasteboard;
    [clipboard clearContents];
    [clipboard setString:text forType:NSPasteboardTypeString];
}

- (void)pasteClipboard {
    NSString *text = [NSPasteboard.generalPasteboard stringForType:NSPasteboardTypeString];
    if (!text.length || [text containsString:@"\033[201~"]) return;
    [self discardPreedit];
    [_terminal pasteText:text];
}

- (BOOL)handleKeyDown:(NSEvent *)event {
    if (event.modifierFlags & NSEventModifierFlagCommand) return [self performKeyEquivalent:event];
    BOOL composing = self.hasMarkedText;
    if (!composing && hostShortcut(event)) return NO;
    BloodTerminalSurface *view = _view;
    NSEvent *translated = translationEvent(_terminal.surface, event);
    NSString *source = view.inputContext.selectedKeyboardInputSource;

    _command = NO;
    _commits = [NSMutableArray array];
    [view interpretKeyEvents:@[translated]];
    NSArray<NSString *> *commits = _commits;
    _commits = nil;
    if (!_terminal.surface || !view.window.isKeyWindow || view.window.firstResponder != view) return YES;
    if (!composing && source && ![source isEqual:view.inputContext.selectedKeyboardInputSource]) return YES;

    ghostty_input_action_e action = event.isARepeat ? GHOSTTY_ACTION_REPEAT : GHOSTTY_ACTION_PRESS;
    ghostty_input_key_s key = terminalKey(event, translated, action);
    if (composing || self.hasMarkedText) {
        for (NSString *text in commits) [self commitText:text action:action];
        if (!commits.count || self.hasMarkedText || !arrowAfterCommit(event)) return YES;
    } else if (commits.count) {
        for (NSString *text in commits) [self sendKey:key text:keyText(translated, text)];
        return YES;
    } else if (!_command && !translated.characters.length &&
               !(event.modifierFlags & (NSEventModifierFlagControl | NSEventModifierFlagFunction))) {
        return YES;
    }

    [self sendKey:key text:keyText(translated, translated.characters)];
    return YES;
}

- (void)sendKey:(ghostty_input_key_s)key text:(NSString *)text {
    if (!_terminal.surface) return;
    if (key.action != GHOSTTY_ACTION_RELEASE) [_pressed addIndex:key.keycode];
    else [_pressed removeIndex:key.keycode];
    key.text = text.UTF8String;
    ghostty_surface_key(_terminal.surface, key);
}

- (void)keyUp:(NSEvent *)event {
    if (![_pressed containsIndex:event.keyCode]) return;
    [self sendKey:terminalKey(event, event, GHOSTTY_ACTION_RELEASE) text:nil];
}

- (void)flagsChanged:(NSEvent *)event {
    NSEventModifierFlags mask = modifierMask(event.keyCode);
    if (!mask || self.hasMarkedText) return;
    BOOL pressed = (event.modifierFlags & mask) != 0;
    if (pressed == [_pressed containsIndex:event.keyCode]) return;
    ghostty_input_action_e action = pressed ? GHOSTTY_ACTION_PRESS : GHOSTTY_ACTION_RELEASE;
    [self sendKey:terminalKey(event, event, action) text:nil];
}

- (void)doCommandBySelector:(SEL)selector {
    _command = selector != NULL;
}

- (void)commitText:(NSString *)text action:(ghostty_input_action_e)action {
    if (!_terminal.surface || !text.length || controlText(text)) return;
    ghostty_input_key_s key = { .action = action, .keycode = UINT32_MAX, .text = text.UTF8String };
    ghostty_surface_key(_terminal.surface, key);
}

- (void)insertText:(id)value replacementRange:(NSRange)range {
    (void)range;
    NSString *text = plainText(value);
    if (!text) return;
    [self unmarkText];
    if (_commits) [_commits addObject:text];
    else [self commitText:text action:GHOSTTY_ACTION_PRESS];
}

- (void)setMarkedText:(id)value selectedRange:(NSRange)selection replacementRange:(NSRange)replacement {
    (void)replacement;
    NSString *text = plainText(value);
    if (!text.length) {
        [self unmarkText];
        return;
    }
    _marked = [[NSAttributedString alloc] initWithString:text];
    NSUInteger start = MIN(selection.location, _marked.length);
    _selection = NSMakeRange(start, MIN(selection.length, _marked.length - start));
    if (!_terminal.surface) return;
    NSUInteger length = [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
    ghostty_surface_preedit(_terminal.surface, text.UTF8String, length);
}

- (void)unmarkText {
    if (!_marked) return;
    _marked = nil;
    if (_terminal.surface) ghostty_surface_preedit(_terminal.surface, "", 0);
}

- (BOOL)hasMarkedText {
    return _marked.length > 0;
}

- (NSRange)markedRange {
    if (!self.hasMarkedText) return NSMakeRange(NSNotFound, 0);
    return NSMakeRange(0, _marked.length);
}

- (NSRange)selectedRange {
    if (self.hasMarkedText) return _selection;
    NSRange selection = NSMakeRange(0, 0);
    selectionText(_terminal.surface, &selection);
    return selection;
}

- (NSArray<NSAttributedStringKey> *)validAttributesForMarkedText {
    return @[];
}

- (NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range actualRange:(NSRangePointer)actual {
    if (actual) *actual = NSMakeRange(NSNotFound, 0);
    if (!range.length || range.location == NSNotFound || range.length > NSUIntegerMax - range.location) return nil;
    NSAttributedString *content = _marked;
    NSRange available = self.markedRange;
    if (!content) {
        NSString *text = selectionText(_terminal.surface, &available);
        if (!text.length) return nil;
        content = [[NSAttributedString alloc] initWithString:text];
    }
    NSRange overlap = NSIntersectionRange(range, available);
    if (!overlap.length) return nil;
    if (actual) *actual = overlap;
    overlap.location -= available.location;
    return [content attributedSubstringFromRange:overlap];
}

- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actual {
    NSView *canvas = _terminal.canvas;
    if (actual) *actual = NSMakeRange(NSNotFound, 0);
    if (!_terminal.surface || !canvas.window) return NSZeroRect;

    double x = 0, y = 0, width = 0, height = 0;
    ghostty_surface_ime_point(_terminal.surface, &x, &y, &width, &height);
    NSUInteger start = MIN(range.location, _marked.length);
    NSUInteger length = MIN(range.length, _marked.length - start);
    if (actual) *actual = NSMakeRange(start, length);
    if (_marked.length) {
        CGFloat advance = width / _marked.length;
        x += start * advance;
        width = length * advance;
    }
    NSRect rect = NSMakeRect(x, NSMaxY(canvas.bounds) - y, width, height);
    return [canvas.window convertRectToScreen:[canvas convertRect:rect toView:nil]];
}

- (NSUInteger)characterIndexForPoint:(NSPoint)point {
    if (!self.hasMarkedText) return NSNotFound;
    NSRect rect = [self firstRectForCharacterRange:self.markedRange actualRange:NULL];
    if (!NSPointInRect(point, rect) || NSWidth(rect) <= 0) return NSNotFound;
    CGFloat fraction = (point.x - NSMinX(rect)) / NSWidth(rect);
    NSUInteger index = MIN((NSUInteger)floor(fraction * _marked.length), _marked.length - 1);
    return [_marked.string rangeOfComposedCharacterSequenceAtIndex:index].location;
}
@end
