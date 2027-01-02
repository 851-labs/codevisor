// What VoiceOver can do with an element: steps, the actions of a row, rotors and the shortcut menu. Included by
// a11y_mac.m.

@implementation UiA11yElement (Actions)

- (BOOL)isRange { return self.roleRaw == UI_A11Y_ROLE_SLIDER || self.roleRaw == UI_A11Y_ROLE_PROGRESS; }
- (id)accessibilityMinValue { return [self isRange] ? @0 : nil; }
- (id)accessibilityMaxValue { return [self isRange] ? @100 : nil; }

// A slider's value, or a splitter to the right and to the left.
- (BOOL)steps { return self.roleRaw == UI_A11Y_ROLE_SLIDER || self.roleRaw == UI_A11Y_ROLE_SPLITTER; }
- (BOOL)step:(uint32_t)action {
    if (!self.steps || !self.isAccessibilityEnabled || !self.store) return NO;
    [self.store emitAction:action nodeId:self.nodeId];
    return YES;
}
- (BOOL)accessibilityPerformIncrement { return [self step:UI_A11Y_ACT_MORE]; }
- (BOOL)accessibilityPerformDecrement { return [self step:UI_A11Y_ACT_LESS]; }

// A line between two panes stands or lies.
- (NSAccessibilityOrientation)accessibilityOrientation {
    return self.relH > self.relW ? NSAccessibilityOrientationVertical : NSAccessibilityOrientationHorizontal;
}

// VoiceOver asks for this when its cursor gets to something out of sight. It has only this older way to ask.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
#pragma clang diagnostic ignored "-Wdeprecated-implementations"
- (NSArray<NSAccessibilityActionName> *)accessibilityActionNames {
    bool turns = self.roleRaw == UI_A11Y_ROLE_LIST || self.roleRaw == UI_A11Y_ROLE_SCROLL_VIEW;
    return [[super accessibilityActionNames] arrayByAddingObjectsFromArray:turns ? @[ SCROLL_TO_VISIBLE, PAGE_UP, PAGE_DOWN ] : @[ SCROLL_TO_VISIBLE ]];
}
- (void)accessibilityPerformAction:(NSAccessibilityActionName)action {
    if ([action isEqualToString:SCROLL_TO_VISIBLE]) [self.store emitAction:UI_A11Y_ACT_VOICE nodeId:self.nodeId];
    else if ([action isEqualToString:PAGE_UP]) [self.store emitAction:UI_A11Y_ACT_PAGE_UP nodeId:self.nodeId];
    else if ([action isEqualToString:PAGE_DOWN]) [self.store emitAction:UI_A11Y_ACT_PAGE_DOWN nodeId:self.nodeId];
    else [super accessibilityPerformAction:action];
}
#pragma clang diagnostic pop

// The buttons that a row shows under the pointer, such as Pin and Archive, as actions of the row itself.
- (void)addActionsTo:(NSMutableArray<NSAccessibilityCustomAction *> *)out {
    for (UiA11yElement *child in self.childList) {
        if (child.roleRaw == UI_A11Y_ROLE_LIST_ITEM || child.roleRaw == UI_A11Y_ROLE_LIST) continue;
        if (child.roleRaw != UI_A11Y_ROLE_BUTTON || child.labelText.length == 0 || !child.isAccessibilityEnabled) {
            [child addActionsTo:out];
            continue;
        }
        __weak UiA11yElement *button = child;
        [out addObject:[[NSAccessibilityCustomAction alloc] initWithName:child.labelText handler:^BOOL {
            return [button accessibilityPerformPress];
        }]];
    }
}
- (NSArray<NSAccessibilityCustomAction *> *)accessibilityCustomActions {
    if (self.roleRaw != UI_A11Y_ROLE_LIST_ITEM) return nil;
    NSMutableArray<NSAccessibilityCustomAction *> *out = [NSMutableArray array];
    [self addActionsTo:out];
    return out.count > 0 ? out : nil;
}

// A list with stops has a rotor for them, one for the headings inside it and one for the links. Only what is drawn is in
// the tree, so a list keeps the next of each drawn for a screen reader, however far away it is.
- (void)addStopsTo:(NSMutableArray<UiA11yElement *> *)out role:(uint8_t)role {
    for (UiA11yElement *child in self.childList) {
        if (child.roleRaw == role && (child.headingLevel > 0u || role == UI_A11Y_ROLE_LINK)) [out addObject:child];
        [child addStopsTo:out role:role];
    }
}
- (NSArray<UiA11yElement *> *)stopsOfRole:(uint8_t)role {
    NSMutableArray<UiA11yElement *> *out = [NSMutableArray array];
    [self addStopsTo:out role:role];
    return out;
}
- (NSArray<NSAccessibilityCustomRotor *> *)accessibilityCustomRotors {
    if (self.roleRaw != UI_A11Y_ROLE_LIST || [self stopsOfRole:UI_A11Y_ROLE_LIST_ITEM].count == 0) return @[];
    return @[
        [[NSAccessibilityCustomRotor alloc] initWithLabel:self.labelText itemSearchDelegate:self],
        [[NSAccessibilityCustomRotor alloc] initWithRotorType:NSAccessibilityCustomRotorTypeHeading itemSearchDelegate:self],
        [[NSAccessibilityCustomRotor alloc] initWithRotorType:NSAccessibilityCustomRotorTypeLink itemSearchDelegate:self],
    ];
}
- (NSAccessibilityCustomRotorItemResult *)rotor:(NSAccessibilityCustomRotor *)rotor
                      resultForSearchParameters:(NSAccessibilityCustomRotorSearchParameters *)search {
    bool rows = rotor.type == NSAccessibilityCustomRotorTypeCustom, headings = rotor.type == NSAccessibilityCustomRotorTypeHeading;
    NSArray<UiA11yElement *> *stops = [self stopsOfRole:rows ? UI_A11Y_ROLE_LIST_ITEM : headings ? UI_A11Y_ROLE_HEADING : UI_A11Y_ROLE_LINK];
    bool down = search.searchDirection == NSAccessibilityCustomRotorSearchDirectionNext;
    id at = search.currentItem.targetElement;
    UiA11yElement *from = [at isKindOfClass:UiA11yPart.class] ? ((UiA11yPart *)at).owner : at;
    // From something between two stops the search goes by the order of the tree.
    bool known = [from isKindOfClass:UiA11yElement.class] && from.store == self.store;
    UiA11yElement *hit = nil;
    for (UiA11yElement *stop in down ? stops : stops.reverseObjectEnumerator.allObjects) {
        if (known && (down ? stop.orderIndex <= from.orderIndex : stop.orderIndex >= from.orderIndex)) continue;
        NSString *said = rows ? stop.valueText : stop.labelText;
        if (search.filterString.length > 0 && ![said localizedCaseInsensitiveContainsString:search.filterString]) continue;
        hit = stop;
        break;
    }
    if (!hit) return nil;
    id target = hit.isItemRow ? (id)[hit part:UI_A11Y_PART_CELL] : (id)hit;
    // A message whose texts say all of it begins with the first of them.
    if (hit.isTextRow) target = hit.rowWords.length > 0 ? (id)[hit part:UI_A11Y_PART_WORDS] : (id)hit.readChildren.firstObject;
    if (!target) return nil;
    NSAccessibilityCustomRotorItemResult *result = [[NSAccessibilityCustomRotorItemResult alloc] initWithTargetElement:target];
    // VoiceOver lists them all, and "Answer" alone doesn't tell which.
    if (rows && hit.valueText.length > 0) {
        NSString *words = [hit.valueText componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet].firstObject;
        if (words.length > 80u) words = [[words substringToIndex:[words rangeOfComposedCharacterSequenceAtIndex:80u].location] stringByAppendingString:@"…"];
        result.customLabel = [NSString stringWithFormat:@"%@: %@", hit.labelText, words];
    }
    return result;
}

// Whether a right click here opens a menu: this element's own, or that of one around it.
- (BOOL)hasMenu {
    UiA11yElement *el = self;
    for (uint32_t depth = 0u; el && depth < A11Y_MAX_PARENT_DEPTH; depth++) {
        if ((el.flagsRaw & UI_A11Y_FLAG_DISABLED) != 0u) return NO;
        if ((el.flagsRaw & (UI_A11Y_FLAG_HAS_MENU | UI_A11Y_FLAG_MENU_BUTTON)) != 0u) return YES;
        el = el.parentId != 0uLL ? el.store.byId[@(el.parentId)] : nil;
    }
    return NO;
}

// A slider and a group of radio buttons have a click, but a press of the whole says nothing. Text takes the
// keyboard.
- (BOOL)presses {
    if (self.isText) return YES;
    return self.canPress && self.roleRaw != UI_A11Y_ROLE_SLIDER && self.roleRaw != UI_A11Y_ROLE_RADIO_GROUP;
}

- (BOOL)isAccessibilityModal { return self.roleRaw == UI_A11Y_ROLE_DIALOG; }

// VoiceOver offers the actions and reads the states that are allowed here, so each kind has only its own.
- (BOOL)isAccessibilitySelectorAllowed:(SEL)selector {
    if (selector == @selector(accessibilityPerformPress)) return self.presses;
    if (selector == @selector(accessibilityPerformIncrement) || selector == @selector(accessibilityPerformDecrement)) return self.steps;
    if (selector == @selector(isAccessibilityModal)) return self.roleRaw == UI_A11Y_ROLE_DIALOG;
    if (selector == @selector(isAccessibilitySelected)) {
        return self.roleRaw == UI_A11Y_ROLE_LIST_ITEM || self.hasPlace || self.isAccessibilitySelected;
    }
    if (selector == @selector(accessibilitySelectedChildren)) return self.roleRaw == UI_A11Y_ROLE_LIST && !self.isTable;
    if (selector == @selector(accessibilityRows) || selector == @selector(accessibilityVisibleRows) ||
        selector == @selector(accessibilitySelectedRows) || selector == @selector(accessibilityColumns) ||
        selector == @selector(accessibilityVisibleColumns) || selector == @selector(accessibilitySelectedColumns) ||
        selector == @selector(accessibilitySelectedCells) ||
        selector == @selector(accessibilityCellForColumn:row:)) return self.isTable;
    if (selector == @selector(accessibilityOrientation)) return self.roleRaw == UI_A11Y_ROLE_SPLITTER;
    if (selector == @selector(isAccessibilityEnabled)) return !self.isItemRow;
    if (selector == @selector(accessibilityVisibleChildren)) return self.isItemRow;
    // Of a cell.
    if (selector == @selector(accessibilityRowIndexRange) ||
        selector == @selector(accessibilityColumnIndexRange)) return NO;
    if (selector == @selector(accessibilityNumberOfCharacters) || selector == @selector(accessibilitySelectedText) ||
        selector == @selector(accessibilitySelectedTextRange) || selector == @selector(accessibilityVisibleCharacterRange) ||
        selector == @selector(accessibilityInsertionPointLineNumber)) return self.isText;
    if (selector == @selector(accessibilityPerformShowMenu)) return self.hasMenu;
    if (selector == @selector(isAccessibilityExpanded)) return self.opens;
    if (selector == @selector(accessibilityIndex)) {
        return self.hasPlace && self.roleRaw != UI_A11Y_ROLE_BUTTON && (!self.isRow || self.isItemRow);
    }
    if (selector == @selector(accessibilityRowCount)) return self.roleRaw == UI_A11Y_ROLE_LIST;
    if (selector == @selector(setAccessibilityValue:) || selector == @selector(setAccessibilitySelectedText:) ||
        selector == @selector(setAccessibilitySelectedTextRange:)) return self.editor != nil;
    return [super isAccessibilitySelectorAllowed:selector];
}

// VoiceOver's "open the shortcut menu".
- (BOOL)accessibilityPerformShowMenu {
    UiA11yStore *st = self.store;
    if (!st || !self.hasMenu) return NO;
    [st emitAction:UI_A11Y_ACT_MENU nodeId:self.nodeId];
    return YES;
}

@end
