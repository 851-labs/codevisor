// A list with numbered rows, as the table that NSTableView shows VoiceOver, and a list to read, as its texts and
// buttons. Included by a11y_mac.m.

@implementation UiA11yPart

- (NSAccessibilityRole)accessibilityRole {
    somebody_asked();
    switch (self.kind) {
        case UI_A11Y_PART_ROW:    return NSAccessibilityRowRole;
        case UI_A11Y_PART_CELL:   return NSAccessibilityCellRole;
        case UI_A11Y_PART_WORDS:  return NSAccessibilityStaticTextRole;
        case UI_A11Y_PART_COLUMN: return NSAccessibilityColumnRole;
    }
}
- (NSAccessibilitySubrole)accessibilitySubrole {
    return self.kind == UI_A11Y_PART_ROW ? NSAccessibilityTableRowSubrole : nil;
}
- (NSString *)accessibilityRoleDescription {
    return NSAccessibilityRoleDescription(self.accessibilityRole, self.accessibilitySubrole);
}
// The cell of a heading holds the heading, which has its own words. The cell of any other row acts for the row.
- (BOOL)speaks { return self.kind == UI_A11Y_PART_CELL && self.owner.isItemRow; }
- (BOOL)isWords { return self.kind == UI_A11Y_PART_WORDS; }
- (id)accessibilityValue { return self.isWords ? self.owner.rowWords : nil; }
- (NSString *)accessibilityHelp { return self.isWords ? self.owner.spokenHelp : nil; }
- (NSRect)accessibilityFrame { return self.owner.accessibilityFrame; }
- (BOOL)isAccessibilityEnabled { return self.owner.isAccessibilityEnabled; }
- (BOOL)isAccessibilitySelected { return self.kind != UI_A11Y_PART_COLUMN && self.owner.isAccessibilitySelected; }
- (BOOL)isAccessibilityFocused { return self.speaks && self.owner.isAccessibilityFocused; }
- (void)setAccessibilityFocused:(BOOL)focused { if (self.speaks || self.isWords) self.owner.accessibilityFocused = focused; }
- (id)accessibilityParent {
    if (self.kind == UI_A11Y_PART_CELL) return self.owner.rowElement;
    if (self.isWords) return self.owner.isItemRow ? [self.owner part:UI_A11Y_PART_CELL] : self.owner.accessibilityParent;
    return self.kind == UI_A11Y_PART_ROW ? self.owner.exposedParent : self.owner;
}
- (NSArray *)accessibilityChildren {
    UiA11yElement *owner = self.owner;
    if (!owner || self.kind == UI_A11Y_PART_COLUMN || self.isWords) return @[];
    if (self.kind == UI_A11Y_PART_ROW) return @[[owner part:UI_A11Y_PART_CELL]];
    if (!owner.isItemRow) return @[owner];
    NSMutableArray *out = [NSMutableArray array];
    if (owner.rowWords.length > 0) [out addObject:[owner part:UI_A11Y_PART_WORDS]];
    for (UiA11yElement *child in owner.exposedChildren) {
        // Its buttons are the actions of the row. VoiceOver would say each of them with every row.
        bool action = child.roleRaw == UI_A11Y_ROLE_BUTTON && child.labelText.length > 0 && child.isAccessibilityEnabled;
        if (!action || child.isAccessibilityFocused) [out addObject:child];
    }
    return out;
}
- (NSArray *)accessibilityVisibleChildren { return self.kind == UI_A11Y_PART_ROW ? self.accessibilityChildren : nil; }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
#pragma clang diagnostic ignored "-Wdeprecated-implementations"
- (NSArray<NSAccessibilityActionName> *)accessibilityActionNames {
    return [[super accessibilityActionNames] arrayByAddingObject:SCROLL_TO_VISIBLE];
}
- (void)accessibilityPerformAction:(NSAccessibilityActionName)action {
    if ([action isEqualToString:SCROLL_TO_VISIBLE]) [self.owner accessibilityPerformAction:action];
    else [super accessibilityPerformAction:action];
}
#pragma clang diagnostic pop
- (NSArray *)accessibilityRows {
    if (self.kind != UI_A11Y_PART_COLUMN) return nil;
    NSMutableArray *cells = [NSMutableArray array];
    for (id row in self.owner.rowElements) [cells addObjectsFromArray:[row accessibilityChildren]];
    return cells;
}
- (NSArray *)accessibilityVisibleRows { return self.accessibilityRows; }
- (NSInteger)accessibilityIndex { return self.kind == UI_A11Y_PART_ROW ? self.owner.accessibilityIndex : 0; }
- (NSRange)accessibilityRowIndexRange { return NSMakeRange((NSUInteger)self.owner.accessibilityIndex, 1); }
- (NSRange)accessibilityColumnIndexRange { return NSMakeRange(0, 1); }
- (NSArray<NSAccessibilityCustomAction *> *)accessibilityCustomActions {
    return self.speaks ? self.owner.accessibilityCustomActions : nil;
}
- (BOOL)accessibilityPerformPress { return self.speaks && self.owner.accessibilityPerformPress; }
- (BOOL)accessibilityPerformShowMenu { return self.speaks && self.owner.accessibilityPerformShowMenu; }
- (BOOL)isAccessibilitySelectorAllowed:(SEL)selector {
    bool cell = self.kind == UI_A11Y_PART_CELL;
    if (selector == @selector(accessibilityPerformPress)) return self.speaks && self.owner.presses;
    if (selector == @selector(accessibilityPerformShowMenu)) return self.speaks && self.owner.hasMenu;
    if (selector == @selector(accessibilityIndex)) return !cell && !self.isWords;
    if (selector == @selector(accessibilityRowIndexRange) || selector == @selector(accessibilityColumnIndexRange) ||
        selector == @selector(isAccessibilityEnabled)) return cell;
    if (selector == @selector(setAccessibilityFocused:)) return self.speaks || self.isWords;
    // VoiceOver sets the focus only on what also tells whether it has it, and a list scrolls by that.
    if (selector == @selector(isAccessibilityFocused)) return self.speaks || (self.isWords && self.owner.isTextRow);
    if (selector == @selector(accessibilityCustomActions)) return self.speaks;
    if (selector == @selector(accessibilityValue) || selector == @selector(accessibilityHelp)) return self.isWords;
    if (selector == @selector(accessibilityRows) || selector == @selector(accessibilityVisibleRows)) {
        return self.kind == UI_A11Y_PART_COLUMN;
    }
    if (selector == @selector(accessibilityVisibleChildren)) return self.kind == UI_A11Y_PART_ROW;
    // AppKit would allow all the rest.
    return selector == @selector(isAccessibilityElement) || selector == @selector(isAccessibilitySelected) ||
        selector == @selector(accessibilityRole) || selector == @selector(accessibilitySubrole) ||
        selector == @selector(accessibilityRoleDescription) || selector == @selector(accessibilityFrame) ||
        selector == @selector(accessibilityActivationPoint) || selector == @selector(accessibilityParent) ||
        selector == @selector(accessibilityWindow) || selector == @selector(accessibilityTopLevelUIElement) ||
        selector == @selector(accessibilityChildren) || selector == @selector(accessibilityChildrenInNavigationOrder);
}

@end

@implementation UiA11yElement (Table)

- (UiA11yPart *)part:(UiA11yPartKind)kind {
    if (!self.parts) self.parts = [NSMutableDictionary dictionary];
    UiA11yPart *part = self.parts[@(kind)];
    if (!part) {
        part = [UiA11yPart new];
        part.owner = self;
        part.kind = kind;
        self.parts[@(kind)] = part;
    }
    return part;
}

// A list with numbered rows to choose from is a table, which is where VoiceOver reads a row's place from.
- (BOOL)isTable {
    if (self.roleRaw != UI_A11Y_ROLE_LIST) return NO;
    for (UiA11yElement *child in self.childList) {
        bool chosen = child.canPress || child.isAccessibilitySelected;
        if (child.roleRaw == UI_A11Y_ROLE_LIST_ITEM && child.hasPlace && chosen) return YES;
    }
    return NO;
}
// A list whose rows are there to be read, such as a chat. VoiceOver gets its texts and buttons one after another.
- (BOOL)isTextList {
    if (self.roleRaw != UI_A11Y_ROLE_LIST || self.isTable) return NO;
    for (UiA11yElement *child in self.childList) if (child.roleRaw == UI_A11Y_ROLE_LIST_ITEM) return YES;
    return NO;
}
- (BOOL)isTextRow {
    return self.roleRaw == UI_A11Y_ROLE_LIST_ITEM && self.store.byId[@(self.parentId)].isTextList;
}
// What is in a row to read, from the top down: its texts, and the links and buttons between them. The name of any other
// row already has its texts.
- (NSArray<UiA11yElement *> *)readChildren {
    NSMutableArray<UiA11yElement *> *out = [NSMutableArray array];
    for (UiA11yElement *child in self.childList) [child addExposedTo:out];
    NSString *name = self.words;
    if (!self.hasOwnTexts) [out filterUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(UiA11yElement *child, NSDictionary *bindings) {
        (void)bindings;
        return child.roleRaw != UI_A11Y_ROLE_LABEL || ![name containsString:child.labelText];
    }]];
    [out sortWithOptions:NSSortStable usingComparator:^NSComparisonResult(UiA11yElement *a, UiA11yElement *b) {
        return [@(NSMinY([self.store viewFrameForElement:a])) compare:@(NSMinY([self.store viewFrameForElement:b]))];
    }];
    return out;
}
- (BOOL)hasOwnTexts { return (self.flagsRaw & UI_A11Y_FLAG_READ_ONLY) != 0u; }
- (BOOL)isFirstText {
    UiA11yElement *row = self.roleRaw == UI_A11Y_ROLE_LABEL ? self.textRow : nil;
    return row.hasOwnTexts && row.readChildren.firstObject == self;
}
// The row to read that this is in.
- (UiA11yElement *)textRow {
    UiA11yElement *el = self;
    for (uint32_t depth = 0u; el && depth < A11Y_MAX_PARENT_DEPTH; depth++) {
        if (el.isTextRow) return el;
        el = el.parentId != 0uLL ? self.store.byId[@(el.parentId)] : nil;
    }
    return nil;
}
// The words of a row to read, before what is in it. Its texts say the rest, and the first of them also its name. A button
// may say all of it, such as the one that opens the row, and a row may only be the name of its buttons.
- (NSString *)readWords {
    NSArray<UiA11yElement *> *inside = self.readChildren;
    if (self.hasOwnTexts && inside.firstObject.roleRaw == UI_A11Y_ROLE_LABEL) return nil;
    if (inside.count > 0 && [self.labelText isEqualToString:self.valueText]) return nil;
    for (UiA11yElement *child in inside) {
        bool text = child.roleRaw == UI_A11Y_ROLE_LABEL || child.roleRaw == UI_A11Y_ROLE_HEADING;
        if (self.hasOwnTexts && text) return self.labelText;
        if ([child.labelText isEqualToString:self.valueText] || [child.labelText isEqualToString:self.labelText]) return nil;
    }
    bool both = self.hasOwnTexts && self.labelText.length > 0 && self.valueText.length > 0;
    return both ? [NSString stringWithFormat:@"%@: %@", self.labelText, self.valueText] : self.words;
}
- (BOOL)isRow {
    if (!self.hasPlace || (self.roleRaw != UI_A11Y_ROLE_LIST_ITEM && self.roleRaw != UI_A11Y_ROLE_HEADING)) return NO;
    return self.store.byId[@(self.parentId)].isTable;
}
// A row that leaves its words to its cell.
- (BOOL)isItemRow { return self.roleRaw == UI_A11Y_ROLE_LIST_ITEM && self.isRow; }
// What a row says: its name, and its value if it has one.
- (NSString *)words {
    NSString *name = self.spokenLabel ?: self.accessibilityTitle;
    id value = self.ownValue;
    if (![value isKindOfClass:NSString.class] || [value length] == 0) return name;
    return name.length > 0 ? [NSString stringWithFormat:@"%@, %@", name, value] : value;
}
- (NSString *)placedWords {
    return [NSString stringWithFormat:@"%@, %u of %u", self.words ?: self.labelText, self.posInSet, self.setSize];
}
// Whether its first and last row are drawn. What is missing between them are gaps, which aren't rows to a listener.
- (BOOL)isWhole {
    uint32_t first = UINT32_MAX, last = 0u, count = 0u;
    for (UiA11yElement *child in self.childList) {
        if (!child.isRow) continue;
        first = MIN(first, child.posInSet);
        last = MAX(last, child.posInSet);
        count = child.setSize;
    }
    return first == 1u && last == count;
}
// VoiceOver counts the rows that it gets. A list with more rows than are drawn says the place by itself.
- (NSString *)rowWords {
    if (self.isTextRow) return self.readWords;
    return self.words.length == 0 || self.store.byId[@(self.parentId)].isWhole ? self.words : self.placedWords;
}
// A heading among the rows has a row around it.
- (id)rowElement { return self.roleRaw == UI_A11Y_ROLE_HEADING ? [self part:UI_A11Y_PART_ROW] : self; }
// Only the rows that are drawn, and `accessibilityRowCount` and each row's index count the same ones.
- (NSArray *)rowElements {
    NSMutableArray<UiA11yElement *> *rows = [NSMutableArray array];
    for (UiA11yElement *child in self.childList) if (child.isRow) [rows addObject:child];
    [rows sortUsingComparator:^NSComparisonResult(UiA11yElement *a, UiA11yElement *b) {
        return [@(a.posInSet) compare:@(b.posInSet)];
    }];
    NSMutableArray *out = [NSMutableArray arrayWithCapacity:rows.count];
    for (UiA11yElement *row in rows) [out addObject:row.rowElement];
    return out;
}
- (NSArray *)accessibilityRows { return self.isTable ? self.rowElements : nil; }
- (NSArray *)accessibilityVisibleRows { return self.accessibilityRows; }
- (NSArray *)accessibilitySelectedRows {
    NSMutableArray *rows = [NSMutableArray array];
    for (id row in self.accessibilityRows) if ([row isAccessibilitySelected]) [rows addObject:row];
    return self.isTable ? rows : nil;
}
- (NSArray *)accessibilityColumns { return self.isTable ? @[[self part:UI_A11Y_PART_COLUMN]] : nil; }
- (NSArray *)accessibilityVisibleColumns { return self.accessibilityColumns; }
- (NSArray *)accessibilitySelectedColumns { return self.isTable ? @[] : nil; }
- (NSArray *)accessibilitySelectedCells {
    NSMutableArray *cells = [NSMutableArray array];
    for (id row in self.accessibilitySelectedRows) [cells addObjectsFromArray:[row accessibilityChildren]];
    return self.isTable ? cells : nil;
}
- (id)accessibilityCellForColumn:(NSInteger)column row:(NSInteger)row {
    if (column != 0) return nil;
    for (id each in self.accessibilityRows) {
        if ([each accessibilityIndex] == row) return [each accessibilityChildren].firstObject;
    }
    return nil;
}

@end
