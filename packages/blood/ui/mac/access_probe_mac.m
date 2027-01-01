// Prints what a11y_mac.m tells VoiceOver, one element a line. packages/blood/ui/mac_access_tests.blood reads it.
#import <Cocoa/Cocoa.h>
static void heard(id element, NSAccessibilityNotificationName name);
static void said(id element, NSAccessibilityNotificationName name, NSDictionary *info);
#define NSAccessibilityPostNotification heard
#define NSAccessibilityPostNotificationWithUserInfo said
#include "a11y_mac.m"

// "2" for a node, and "2.cell" for what a table has around it.
static NSString *id_of(id element) {
    if ([element isKindOfClass:UiA11yElement.class]) return @(((UiA11yElement *)element).nodeId).stringValue;
    if (![element isKindOfClass:UiA11yPart.class]) return NSStringFromClass([element class]);
    static NSString *const kinds[] = {@"row", @"cell", @"words", @"column"};
    UiA11yPart *part = element;
    return [NSString stringWithFormat:@"%llu.%@", part.owner.nodeId, kinds[part.kind]];
}

static NSString *ids_of(NSArray *elements) {
    NSMutableArray *ids = [NSMutableArray array];
    for (id element in elements) [ids addObject:id_of(element)];
    return ids.count > 0 ? [ids componentsJoinedByString:@","] : nil;
}

static void heard(id element, NSAccessibilityNotificationName name) {
    if ([element isKindOfClass:NSView.class]) return;
    printf("%s heard %s\n", id_of(element).UTF8String, name.UTF8String);
}

static void said(id element, NSAccessibilityNotificationName name, NSDictionary *info) {
    (void)element;
    (void)name;
    printf("said %s\n", [info[NSAccessibilityAnnouncementKey] UTF8String]);
}

static uint8_t words[1024];
static uint32_t used;

static uint32_t put(const char *text) {
    uint32_t len = (uint32_t)strlen(text);
    if (len > sizeof(words) - used) abort();
    memcpy(words + used, text, len);
    used += len;
    return len;
}

static UiA11yNode node(uint64_t id, uint64_t parent, uint8_t role, const char *label, const char *value, uint8_t flags) {
    UiA11yNode n = { .id = id, .parent = parent, .w = 10.0f, .h = 10.0f, .role = role, .flags = flags };
    n.label_at = used;
    n.label_len = put(label);
    n.value_at = used;
    n.value_len = put(value);
    return n;
}

static UiA11yNode placed(UiA11yNode n, uint32_t pos, uint32_t count) {
    n.pos_in_set = pos;
    n.set_size = count;
    return n;
}

static UiA11yNode pressed(UiA11yNode n) {
    n.acts = UI_A11Y_CAN_PRESS;
    return n;
}

static UiA11yNode at(float y, UiA11yNode n) {
    n.y = y;
    return n;
}

static UiA11yNode tall(UiA11yNode n) {
    n.h = 100.0f;
    return n;
}

static UiA11yNode leveled(UiA11yNode n, uint16_t level) {
    n.level = level;
    return n;
}

static void say(NSMutableString *line, NSString *name, id value) {
    if (value) [line appendFormat:@" %@=%@", name, value];
}

static void print_element(NSAccessibilityElement *el) {
    NSMutableString *line = [NSMutableString stringWithFormat:@"%@: %@", id_of(el), el.accessibilityRole];
    say(line, @"sub", el.accessibilitySubrole);
    say(line, @"kind", el.accessibilityRoleDescription);
    say(line, @"title", el.accessibilityTitle);
    say(line, @"label", el.accessibilityLabel);
    say(line, @"value", el.accessibilityValue);
    say(line, @"placeholder", el.accessibilityPlaceholderValue);
    say(line, @"help", el.accessibilityHelp);
    if (@available(macOS 26.0, *)) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        if ([el.accessibilityAttributeNames containsObject:NSAccessibilityHeadingLevelAttribute]) {
            say(line, @"level", [el accessibilityAttributeValue:NSAccessibilityHeadingLevelAttribute]);
        }
#pragma clang diagnostic pop
    }
    if ([el isAccessibilitySelectorAllowed:@selector(isAccessibilityExpanded)]) say(line, @"open", @(el.isAccessibilityExpanded));
    if ([el isAccessibilitySelectorAllowed:@selector(accessibilityIndex)]) say(line, @"index", @(el.accessibilityIndex));
    if ([el isAccessibilitySelectorAllowed:@selector(accessibilityRowCount)]) say(line, @"rows", @(el.accessibilityRowCount));
    if ([el isAccessibilitySelectorAllowed:@selector(isAccessibilityModal)]) say(line, @"modal", @(el.isAccessibilityModal));
    if ([el isAccessibilitySelectorAllowed:@selector(accessibilityNumberOfCharacters)]) [line appendString:@" text"];
    if ([el isAccessibilitySelectorAllowed:@selector(accessibilityPerformPress)]) [line appendString:@" press"];
    if ([el isAccessibilitySelectorAllowed:@selector(accessibilityPerformIncrement)]) [line appendString:@" step"];
    if ([el isAccessibilitySelectorAllowed:@selector(accessibilityRowIndexRange)]) {
        say(line, @"at", NSStringFromRange(el.accessibilityRowIndexRange));
    }
    bool row = [el.accessibilityRole isEqualToString:NSAccessibilityRowRole];
    if ([el isAccessibilitySelectorAllowed:@selector(accessibilityOrientation)]) {
        [line appendString:el.accessibilityOrientation == NSAccessibilityOrientationVertical ? @" upright" : @" lying"];
    }
    if (row && [el isAccessibilitySelectorAllowed:@selector(isAccessibilityEnabled)]) [line appendString:@" enabled"];
    say(line, @"holds", ids_of(el.accessibilityChildren));
    if ([el isAccessibilitySelectorAllowed:@selector(accessibilityRows)]) {
        say(line, @"has", ids_of(el.accessibilityRows));
    }
    if ([el isAccessibilitySelectorAllowed:@selector(accessibilitySelectedRows)]) {
        say(line, @"selected", ids_of(el.accessibilitySelectedRows));
    }
    puts(line.UTF8String);
    for (id child in el.accessibilityChildren) {
        if (el.isAccessibilityElement && [child accessibilityParent] != el) {
            printf("%s has another parent\n", id_of(child).UTF8String);
        }
        if ([child isKindOfClass:UiA11yPart.class]) print_element(child);
    }
}

int main(void) {
    @autoreleasepool {
        UiA11yNode nodes[] = {
            node(1, 0, UI_A11Y_ROLE_LIST, "Threads", "", 0),
            placed(node(25, 1, UI_A11Y_ROLE_HEADING, "Pinned", "", 0), 2, 10),
            placed(pressed(node(2, 1, UI_A11Y_ROLE_LIST_ITEM, "Fix the map", "", UI_A11Y_FLAG_SELECTED)), 3, 10),
            node(3, 0, UI_A11Y_ROLE_LIST, "Models", "", 0),
            placed(pressed(node(4, 3, UI_A11Y_ROLE_BUTTON, "Standard", "", UI_A11Y_FLAG_SELECTED)), 2, 4),
            placed(pressed(node(5, 3, UI_A11Y_ROLE_BUTTON, "Fast", "", UI_A11Y_FLAG_CHECKED)), 3, 4),
            placed(pressed(node(6, 3, UI_A11Y_ROLE_BUTTON, "Large\x1fSlower", "", UI_A11Y_FLAG_CHECKED)), 4, 4),
            leveled(node(7, 0, UI_A11Y_ROLE_HEADING, "Changes", "", 0), 2),
            placed(node(8, 0, UI_A11Y_ROLE_HEADING, "Today", "", 0), 1, 5),
            pressed(node(9, 0, UI_A11Y_ROLE_BUTTON, "Worked for 12s", "", UI_A11Y_FLAG_COLLAPSED)),
            pressed(node(10, 0, UI_A11Y_ROLE_DISCLOSURE, "Expand Maps", "", UI_A11Y_FLAG_COLLAPSED)),
            pressed(node(11, 1, UI_A11Y_ROLE_LIST_ITEM, "Maps", "", UI_A11Y_FLAG_COLLAPSED)),
            node(12, 0, UI_A11Y_ROLE_SEARCH_FIELD, "Search", "", 0),
            node(13, 0, UI_A11Y_ROLE_SECRET_FIELD, "API key\nEnter your key", "•••", 0),
            node(14, 0, UI_A11Y_ROLE_TEXT_FIELD, "Name", "Name", 0),
            node(15, 0, UI_A11Y_ROLE_LABEL, "Plain words", "", 0),
            pressed(node(16, 0, UI_A11Y_ROLE_SLIDER, "Volume", "60", 0)),
            tall(node(17, 0, UI_A11Y_ROLE_SPLITTER, "Resize sidebar", "254", 0)),
            placed(node(20, 1, UI_A11Y_ROLE_LIST_ITEM, "Answer", "Done.", UI_A11Y_FLAG_READ_ONLY), 5, 10),
            pressed(node(21, 0, UI_A11Y_ROLE_BUTTON, "New Thread", "", 0)),
            node(22, 21, UI_A11Y_ROLE_GROUP, "", "", 0),
            node(23, 22, UI_A11Y_ROLE_LABEL, "New Thread", "", 0),
            node(24, 22, UI_A11Y_ROLE_LABEL, "3 drafts", "", 0),
            pressed(node(26, 2, UI_A11Y_ROLE_BUTTON, "Pin Fix the map", "", 0)),
            node(30, 0, UI_A11Y_ROLE_LIST, "Messages", "", 0),
            placed(node(31, 30, UI_A11Y_ROLE_LIST_ITEM, "You", "Why?", UI_A11Y_FLAG_READ_ONLY), 1, 4),
            placed(node(32, 30, UI_A11Y_ROLE_LIST_ITEM, "Work", "Worked for 9s", UI_A11Y_FLAG_READ_ONLY), 2, 4),
            pressed(node(33, 32, UI_A11Y_ROLE_BUTTON, "Worked for 9s", "", 0)),
            placed(node(34, 30, UI_A11Y_ROLE_LIST_ITEM, "Answer", "One. Two.", UI_A11Y_FLAG_READ_ONLY), 3, 4),
            pressed(at(30.0f, node(35, 34, UI_A11Y_ROLE_BUTTON, "Copy code", "", 0))),
            at(50.0f, node(36, 34, UI_A11Y_ROLE_LABEL, "Two.", "", 0)),
            at(10.0f, node(37, 34, UI_A11Y_ROLE_LABEL, "One.", "", 0)),
            placed(node(38, 30, UI_A11Y_ROLE_LIST_ITEM, "Answer actions", "Answer actions", 0), 4, 4),
            pressed(node(39, 38, UI_A11Y_ROLE_BUTTON, "Copy answer", "", 0)),
            node(18, 0, UI_A11Y_ROLE_DIALOG, "Preview", "", 0),
            pressed(node(27, 18, UI_A11Y_ROLE_BUTTON, "Open", "", 0)),
            pressed(node(19, 0, UI_A11Y_ROLE_LINK, "Notes", "", 0)),
        };
        const uint64_t count = sizeof(nodes) / sizeof(nodes[0]);
        NSRect frame = NSMakeRect(0, 0, 100, 100);
        NSWindow *window = [[NSWindow alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:YES];
        NSView *view = [[NSView alloc] initWithFrame:frame];
        [window.contentView addSubview:view];
        UiMacA11y *a = ui_mac_a11y_create((__bridge void *)view, NULL, NULL);
        if (!ui_mac_a11y_update(a, nodes, count, NULL, 0, words, used, 0, false)) return 1;
        for (UiA11yElement *el in store_of(a).order) print_element(el);
        for (uint64_t i = 0; i < count; i++) {
            if (nodes[i].flags == UI_A11Y_FLAG_COLLAPSED) nodes[i].flags = UI_A11Y_FLAG_EXPANDED;
        }
        if (!ui_mac_a11y_update(a, nodes, count, NULL, 0, words, used, 0, false)) return 1;
        // An arrow key in the search chooses another row.
        for (uint64_t i = 0; i < count; i++) if (nodes[i].id == 5) nodes[i].flags |= UI_A11Y_FLAG_SELECTED;
        if (!ui_mac_a11y_update(a, nodes, count, NULL, 0, words, used, 12, true)) return 1;
        if (!ui_mac_a11y_update(a, nodes, count, NULL, 0, words, used, 27, true)) return 1;
        [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.3]];
        ui_mac_a11y_destroy(a);
    }
    return 0;
}
