// The text of a field for VoiceOver: its letters, lines and selection, and changes to them. Included by a11y_mac.m.

@implementation UiA11yElement (Text)

- (NSString *)accessibilityPlaceholderValue {
    NSRange line = [self.labelText rangeOfString:@"\n"];
    if (!self.isText || line.location == NSNotFound) return nil;
    return [self.labelText substringFromIndex:NSMaxRange(line)];
}

// VoiceOver reads the letters and words that the caret passes through these. Its lines are the
// text's own, without the wrapping.
- (BOOL)isText { return self.roleRaw == UI_A11Y_ROLE_TEXT_AREA || is_line_field(self.roleRaw); }
- (NSString *)accessibilityStringForRange:(NSRange)range {
    if (![self isText] || range.location > self.valueText.length) return nil;
    return [self.valueText substringWithRange:NSMakeRange(range.location, MIN(range.length, self.valueText.length - range.location))];
}
- (NSAttributedString *)accessibilityAttributedStringForRange:(NSRange)range {
    NSString *text = [self accessibilityStringForRange:range];
    return text ? [[NSAttributedString alloc] initWithString:text] : nil;
}
- (NSRange)accessibilityVisibleCharacterRange {
    NSRange seen = self.editor ? [self.editor visibleText] : NSMakeRange(NSNotFound, 0);
    return seen.location == NSNotFound ? NSMakeRange(0, self.valueText.length) : NSIntersectionRange(seen, NSMakeRange(0, self.valueText.length));
}
// The view that edits this text while it has the keyboard.
- (NSView<UiTextGeometry> *)editor {
    NSView *view = self.store.hostView;
    if (![self isText] || !self.isAccessibilityEnabled || !self.isAccessibilityFocused) return nil;
    return [view conformsToProtocol:@protocol(UiTextGeometry)] ? (NSView<UiTextGeometry> *)view : nil;
}
- (NSRect)accessibilityFrameForRange:(NSRange)range {
    NSRect r;
    return [self.editor screenRect:&r ofText:range lines:UINT32_MAX] ? r : NSZeroRect;
}
- (NSRange)accessibilityRangeForPosition:(NSPoint)point {
    NSUInteger at = self.editor ? [(id<NSTextInputClient>)self.editor characterIndexForPoint:point] : NSNotFound;
    return at < self.valueText.length ? [self.valueText rangeOfComposedCharacterSequenceAtIndex:at] : NSMakeRange(NSNotFound, 0);
}
- (void)setAccessibilitySelectedTextRange:(NSRange)range {
    if (range.location <= self.valueText.length && range.length <= self.valueText.length - range.location) [self.editor selectText:range];
}
- (void)setAccessibilitySelectedText:(NSString *)text {
    NSRange r = [self accessibilitySelectedTextRange];
    if (r.location != NSNotFound) [self.editor replaceText:r with:text ?: @""];
}
- (void)setAccessibilityValue:(id)value {
    NSString *text = [value isKindOfClass:NSAttributedString.class] ? [value string] : value;
    if ([text isKindOfClass:NSString.class]) [self.editor replaceText:NSMakeRange(0, self.valueText.length) with:text];
}
- (NSInteger)accessibilityLineForIndex:(NSInteger)index {
    NSInteger line = 0;
    NSUInteger end = MIN((NSUInteger)MAX(index, 0), self.valueText.length);
    for (NSUInteger i = 0; i < end; i++) if ([self.valueText characterAtIndex:i] == '\n') line++;
    return line;
}
- (NSRange)accessibilityRangeForLine:(NSInteger)line {
    if (![self isText] || line < 0) return NSMakeRange(NSNotFound, 0);
    NSUInteger from = 0;
    for (; line > 0; line--) {
        NSRange hit = [self.valueText rangeOfString:@"\n" options:0 range:NSMakeRange(from, self.valueText.length - from)];
        if (hit.location == NSNotFound) return NSMakeRange(NSNotFound, 0);
        from = NSMaxRange(hit);
    }
    return [self.valueText lineRangeForRange:NSMakeRange(from, 0)];
}
- (NSInteger)accessibilityInsertionPointLineNumber {
    NSRange r = [self accessibilitySelectedTextRange];
    return r.location == NSNotFound ? 0 : [self accessibilityLineForIndex:(NSInteger)r.location];
}

@end
