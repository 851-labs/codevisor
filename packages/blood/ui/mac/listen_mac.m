// Reads the trees that a window hands to the Mac, and prints what VoiceOver says for them, one line for each stop of its
// cursor. `Scene.access_script` writes the trees, and packages/blood/kit/testing/voiceover.blood runs this.
//
// The rules are what VoiceOver of macOS 27 did when somebody listened (apps/client/docs/VOICEOVER.md): of a row in a table
// it says what is in the cell and never the cell's own name, and it skips what has no words.
#import <Cocoa/Cocoa.h>
static void posted(id element, NSAccessibilityNotificationName name);
static void said(id element, NSAccessibilityNotificationName name, NSDictionary *info);
#define NSAccessibilityPostNotification posted
#define NSAccessibilityPostNotificationWithUserInfo said
#include "a11y_mac.m"

static void posted(id element, NSAccessibilityNotificationName name) {
    (void)element;
    (void)name;
}

static void line(NSString *kind, NSString *words) {
    NSString *flat = [words stringByReplacingOccurrencesOfString:@"\n" withString:@" "];
    printf("%s: %s\n", kind.UTF8String, flat.UTF8String);
}

static void said(id element, NSAccessibilityNotificationName name, NSDictionary *info) {
    (void)element;
    if ([name isEqualToString:NSAccessibilityAnnouncementRequestedNotification]) line(@"said", info[NSAccessibilityAnnouncementKey]);
}

// The name, state and value of one element, without what is in it.
static NSString *words_of(NSAccessibilityElement *el) {
    NSMutableArray<NSString *> *words = [NSMutableArray array];
    id value = el.accessibilityValue;
    for (id part in @[el.accessibilityTitle ?: @"", el.accessibilityLabel ?: @"", [value isKindOfClass:NSString.class] ? value : @""]) {
        if ([part length] > 0 && ![words containsObject:part]) [words addObject:part];
    }
    return [words componentsJoinedByString:@", "];
}

static void listen_to(id each);

// A row is silent when there is only its buttons to say.
static void listen_to_row(NSAccessibilityElement *row) {
    NSMutableArray<NSString *> *words = [NSMutableArray array];
    bool text = false;
    for (NSAccessibilityElement *cell in row.accessibilityChildren) {
        for (NSAccessibilityElement *el in cell.accessibilityChildren) {
            NSString *own = words_of(el);
            if (own.length == 0) continue;
            [words addObject:own];
            bool button = [el.accessibilityRole isEqualToString:NSAccessibilityButtonRole];
            if (!button) text = true;
        }
    }
    // What names its actions tells which row it is.
    if (!text) for (NSAccessibilityCustomAction *action in row.accessibilityCustomActions) [words addObject:action.name];
    if (row.isAccessibilitySelected) [words addObject:@"selected"];
    line(text ? @"row" : @"SILENT row", [words componentsJoinedByString:@", "]);
}

// The first lines of a text, as the arrow keys read them, also without the keyboard in it.
static void listen_to_lines(UiA11yElement *el) {
    for (NSInteger i = 0; i < 3; i++) {
        NSRange range = [el accessibilityRangeForLine:i];
        if (range.location == NSNotFound || range.length == 0) return;
        line(@"line", [[el accessibilityStringForRange:range] stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet]);
    }
}

// What the cursor comes to when it jumps through a list from its start, by each thing that the list lets it jump by.
static void jump_through(NSAccessibilityElement *list) {
    for (NSAccessibilityCustomRotor *rotor in list.accessibilityCustomRotors) {
        NSString *kind = rotor.type == NSAccessibilityCustomRotorTypeHeading ? @"headings"
            : rotor.type == NSAccessibilityCustomRotorTypeLink ? @"links" : rotor.label;
        NSAccessibilityCustomRotorSearchParameters *search = [NSAccessibilityCustomRotorSearchParameters new];
        search.searchDirection = NSAccessibilityCustomRotorSearchDirectionNext;
        search.filterString = @"";
        for (NSUInteger i = 0; i < 1000; i++) {
            NSAccessibilityCustomRotorItemResult *hit = [rotor.itemSearchDelegate rotor:rotor resultForSearchParameters:search];
            if (!hit) break;
            line([@"jump by " stringByAppendingString:kind], hit.customLabel ?: words_of((id)hit.targetElement));
            search.currentItem = hit;
        }
    }
}

static void listen_to(id each) {
    NSAccessibilityElement *el = each;
    NSAccessibilityRole role = el.accessibilityRole;
    NSString *words = words_of(el);
    if ([role isEqualToString:NSAccessibilityTableRole]) {
        line(words.length > 0 ? @"table" : @"SILENT table", words);
        for (NSAccessibilityElement *row in el.accessibilityRows) listen_to_row(row);
        return;
    }
    if ([role isEqualToString:NSAccessibilityRowRole]) {
        // Outside a table VoiceOver has no cells to go by.
        line(@"SILENT row", words);
        return;
    }
    if ([role isEqualToString:NSAccessibilityTextAreaRole]) {
        line(el.accessibilityLabel.length > 0 ? @"text area" : @"SILENT text area", el.accessibilityLabel ?: @"");
        listen_to_lines(each);
        return;
    }
    bool holds = [role isEqualToString:NSAccessibilityGroupRole] || [role isEqualToString:NSAccessibilityListRole]
        || [role isEqualToString:NSAccessibilityScrollAreaRole] || [role isEqualToString:NSAccessibilityGridRole]
        || [role isEqualToString:NSAccessibilityRadioGroupRole];
    if (holds) {
        if (words.length > 0) line(@"group", words);
        for (id child in el.accessibilityChildrenInNavigationOrder) listen_to(child);
        jump_through(el);
        return;
    }
    NSString *kind = el.accessibilityRoleDescription ?: role;
    // It sets the focus only on what also tells whether it has it, and a list scrolls by that.
    bool follows = [el isAccessibilitySelectorAllowed:@selector(isAccessibilityFocused)]
        && [el isAccessibilitySelectorAllowed:@selector(setAccessibilityFocused:)];
    if (!follows) line([@"SILENT for the list around " stringByAppendingString:kind], words);
    line(words.length > 0 ? kind : [@"SILENT " stringByAppendingString:kind], words);
}

static NSData *bytes_of(NSString *hex) {
    NSMutableData *out = [NSMutableData data];
    for (NSUInteger i = 0; i + 1 < hex.length; i += 2) {
        uint8_t b = (uint8_t)strtoul([hex substringWithRange:NSMakeRange(i, 2)].UTF8String, NULL, 16);
        [out appendBytes:&b length:1];
    }
    return out;
}

// One tree: the lines of its nodes, then what has the keyboard.
static bool show(UiMacA11y *a, NSArray<NSString *> *lines, uint64_t focus, NSMutableSet<NSNumber *> *known) {
    NSMutableData *nodes = [NSMutableData data];
    NSMutableData *text = [NSMutableData data];
    NSMutableSet<NSNumber *> *now = [NSMutableSet set];
    for (NSString *each in lines) {
        NSArray<NSString *> *f = [each componentsSeparatedByString:@" "];
        if (f.count != 14) return false;
        NSData *label = bytes_of(f[12]);
        NSData *value = bytes_of(f[13]);
        UiA11yNode n = {
            .id = strtoull(f[0].UTF8String, NULL, 10), .parent = strtoull(f[1].UTF8String, NULL, 10),
            .role = (uint8_t)f[2].intValue, .flags = (uint8_t)f[3].intValue, .acts = (uint32_t)f[4].intValue,
            .level = (uint16_t)f[5].intValue, .pos_in_set = (uint32_t)f[6].longLongValue, .set_size = (uint32_t)f[7].longLongValue,
            .x = f[8].floatValue, .y = f[9].floatValue, .w = f[10].floatValue, .h = f[11].floatValue,
            .label_at = (uint32_t)text.length, .label_len = (uint32_t)label.length,
            .value_at = (uint32_t)(text.length + label.length), .value_len = (uint32_t)value.length,
        };
        [text appendData:label];
        [text appendData:value];
        [nodes appendBytes:&n length:sizeof(n)];
        [now addObject:@(n.id)];
    }
    NSMutableData *gone = [NSMutableData data];
    for (NSNumber *id_ in known) {
        uint64_t bits = id_.unsignedLongLongValue;
        if (![now containsObject:id_]) [gone appendBytes:&bits length:sizeof(bits)];
    }
    [known setSet:now];
    bool ok = ui_mac_a11y_update(a, nodes.bytes, nodes.length / sizeof(UiA11yNode), gone.bytes, gone.length / sizeof(uint64_t),
                                 text.bytes, text.length, focus, true);
    // Some of it is said a moment later.
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.15]];
    return ok;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        NSString *script = argc == 2 ? [NSString stringWithContentsOfFile:@(argv[1]) encoding:NSUTF8StringEncoding error:NULL] : nil;
        if (!script) return 2;
        NSRect frame = NSMakeRect(0, 0, 100, 100);
        NSWindow *window = [[NSWindow alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:YES];
        NSView *view = [[NSView alloc] initWithFrame:frame];
        [window.contentView addSubview:view];
        UiMacA11y *a = ui_mac_a11y_create((__bridge void *)view, NULL, NULL);
        NSMutableSet<NSNumber *> *known = [NSMutableSet set];
        NSMutableArray<NSString *> *lines = [NSMutableArray array];
        for (NSString *each in [script componentsSeparatedByString:@"\n"]) {
            if ([each hasPrefix:@"end "]) {
                // VoiceOver is told what changes from the first tree on, and that one is no news.
                if (!show(a, lines, strtoull([each substringFromIndex:4].UTF8String, NULL, 10), known)) return 1;
                [lines removeAllObjects];
            } else if ([each isEqualToString:@"listen"]) {
                NSMutableArray *roots = [NSMutableArray array];
                for (UiA11yElement *el in store_of(a).roots) [el addExposedTo:roots];
                for (id el in roots) listen_to(el);
            } else if (each.length > 0) {
                [lines addObject:each];
            }
        }
        ui_mac_a11y_destroy(a);
    }
    return 0;
}
