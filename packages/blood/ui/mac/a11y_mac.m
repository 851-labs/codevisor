// Native macOS accessibility cache (packages/blood/ui/mac/a11y_mac.m):
// Bridges incremental ui.engine.Access / TreeUpdate diffs (UiA11yNode) to persistent
// NSAccessibilityElement objects without touching mut App state during VoiceOver queries.
// Works headless when ns_view_or_null == NULL (zero display wakes or AppKit windows).
#if !__has_feature(objc_arc)
#error "packages/blood/ui/mac requires -fobjc-arc"
#endif
#import <Cocoa/Cocoa.h>
#include <limits.h>
#include <math.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include "ui_abi.h"

#define A11Y_MAX_PARENT_DEPTH 128u
// No app nests this deep. What walks the children calls itself, and the tree may come from another process.
#define A11Y_MAX_DEPTH 512u

@class UiA11yStore;
@class UiA11yElement;
@class UiA11yPart;

// macOS 26 has a role and a level attribute for headings. Before it, WebKit's form is the one that VoiceOver
// steps through: the same role by name, with the level as the value. The access tests force it.
static bool heading_has_level_attribute(void) {
#ifdef UI_A11Y_TEST_OLD_HEADINGS
    return false;
#else
    if (@available(macOS 26.0, *)) return true;
    return false;
#endif
}

static NSAccessibilityRole ns_role_for(uint8_t role) {
    switch (role) {
        case UI_A11Y_ROLE_GROUP:       return NSAccessibilityGroupRole;
        case UI_A11Y_ROLE_GRID:        return NSAccessibilityGridRole;
        case UI_A11Y_ROLE_SCROLL_VIEW: return NSAccessibilityScrollAreaRole;
        case UI_A11Y_ROLE_LIST:        return NSAccessibilityListRole;
        case UI_A11Y_ROLE_LIST_ITEM:   return NSAccessibilityRowRole;
        case UI_A11Y_ROLE_HEADING:     return @"AXHeading";
        case UI_A11Y_ROLE_LABEL:       return NSAccessibilityStaticTextRole;
        case UI_A11Y_ROLE_BUTTON:      return NSAccessibilityButtonRole;
        case UI_A11Y_ROLE_TEXT_FIELD:
        case UI_A11Y_ROLE_SEARCH_FIELD:
        case UI_A11Y_ROLE_SECRET_FIELD: return NSAccessibilityTextFieldRole;
        case UI_A11Y_ROLE_SWITCH:      return NSAccessibilityCheckBoxRole;
        case UI_A11Y_ROLE_DIALOG:      return NSAccessibilityGroupRole;
        case UI_A11Y_ROLE_EMBED:       return NSAccessibilityGroupRole;
        case UI_A11Y_ROLE_CHECK_BOX:   return NSAccessibilityCheckBoxRole;
        case UI_A11Y_ROLE_RADIO:       return NSAccessibilityRadioButtonRole;
        case UI_A11Y_ROLE_RADIO_GROUP: return NSAccessibilityRadioGroupRole;
        case UI_A11Y_ROLE_SLIDER:      return NSAccessibilitySliderRole;
        case UI_A11Y_ROLE_POP_UP:      return NSAccessibilityPopUpButtonRole;
        case UI_A11Y_ROLE_LINK:        return NSAccessibilityLinkRole;
        case UI_A11Y_ROLE_PROGRESS:    return NSAccessibilityProgressIndicatorRole;
        case UI_A11Y_ROLE_DISCLOSURE:  return NSAccessibilityDisclosureTriangleRole;
        case UI_A11Y_ROLE_TEXT_AREA:   return NSAccessibilityTextAreaRole;
        case UI_A11Y_ROLE_SPLITTER:    return NSAccessibilitySplitterRole;
        case UI_A11Y_ROLE_IMAGE:       return NSAccessibilityImageRole;
        default:                       return NSAccessibilityGroupRole;
    }
}

// A field of one line, of any kind.
static bool is_line_field(uint8_t role) {
    return role == UI_A11Y_ROLE_TEXT_FIELD || role == UI_A11Y_ROLE_SEARCH_FIELD || role == UI_A11Y_ROLE_SECRET_FIELD;
}

static NSString *utf8_slice(const uint8_t *bytes, uint64_t total, uint32_t at, uint32_t len) {
    if (!bytes || len == 0u) return @"";
    uint64_t start = (uint64_t)at;
    uint64_t span = (uint64_t)len;
    if (start > total || span > total - start) return @"";
    NSString *s = [[NSString alloc] initWithBytes:bytes + start
                                           length:(NSUInteger)span
                                         encoding:NSUTF8StringEncoding];
    if (!s) {
        // Invalid UTF-8 bytes fall back to lossy ASCII '?' replacement rather than returning nil.
        NSMutableString *safe = [NSMutableString stringWithCapacity:(NSUInteger)span];
        for (uint64_t i = 0; i < span; i++) {
            uint8_t b = bytes[start + i];
            unichar ch = (b < 128u) ? (unichar)b : (unichar)'?';
            [safe appendFormat:@"%C", ch];
        }
        return safe;
    }
    return s;
}

@interface UiA11yElement : NSAccessibilityElement
@property (nonatomic, strong) NSMutableDictionary<NSNumber *, UiA11yPart *> *parts;
@property (nonatomic, weak)   UiA11yStore *store;
@property (nonatomic, assign) uint64_t     nodeId;
@property (nonatomic, assign) uint64_t     parentId;
@property (nonatomic, assign) uint8_t      roleRaw;
@property (nonatomic, assign) uint8_t      flagsRaw;
@property (nonatomic, assign) BOOL         canPress;
@property (nonatomic, assign) uint16_t     headingLevel;
@property (nonatomic, assign) float        relX;
@property (nonatomic, assign) float        relY;
@property (nonatomic, assign) float        relW;
@property (nonatomic, assign) float        relH;
@property (nonatomic, assign) uint32_t     posInSet;
@property (nonatomic, assign) uint32_t     setSize;
@property (nonatomic, copy)   NSString    *labelText;
@property (nonatomic, copy)   NSString    *valueText;
@property (nonatomic, copy)   NSString    *helpText;
@property (nonatomic, assign) NSUInteger   orderIndex;
@property (nonatomic, assign) uint64_t     seenSeq;
@property (nonatomic, assign) uint64_t     addedSeq;
@property (nonatomic, assign) uint8_t      visitState;
@property (nonatomic, assign) uint32_t     depth;
@property (nonatomic, strong) NSMutableArray<UiA11yElement *> *childList;
- (void)invalidateElement;
- (UiA11yElement *)exposedParent;
- (NSArray *)exposedChildren;
- (BOOL)hasPlace;
- (BOOL)opens;
- (NSString *)spokenLabel;
- (id)spokenValue;
- (id)ownValue;
- (NSString *)spokenHelp;
- (BOOL)isPlainGroup;
- (BOOL)isLeftOut;
- (UiA11yElement *)dialog;
- (void)addExposedTo:(NSMutableArray *)out;
@end

@interface UiA11yStore : NSObject
@property (nonatomic, weak)   NSView *hostView;
@property (nonatomic, assign) UiA11yActionCb actionCb;
@property (nonatomic, assign) void *actionCtx;
@property (nonatomic, assign) float uiScale;
@property (nonatomic, assign) NSPoint origin;    // Of the tree in the view.
@property (nonatomic, weak) id container;        // What holds the roots, when it isn't the view.
@property (nonatomic, assign) BOOL away;         // The keyboard is with another tree of the same window.
@property (nonatomic, assign) uint64_t focusId;
@property (nonatomic, assign) uint64_t dialogId; // What the keyboard is in.
@property (nonatomic, assign) uint64_t updateSeq;
@property (nonatomic, strong) NSMutableDictionary<NSNumber *, UiA11yElement *> *byId;
@property (nonatomic, strong) NSMutableArray<UiA11yElement *> *order;
@property (nonatomic, strong) NSMutableArray<UiA11yElement *> *roots;
- (NSRect)viewFrameForElement:(UiA11yElement *)el;
- (NSRect)screenFrameForElement:(UiA11yElement *)el;
- (void)emitAction:(uint32_t)action nodeId:(uint64_t)nodeId;
- (void)rebuildLinks;
@end

#include "a11y_parts_mac.h"
#include "a11y_table_mac.inc"
#include "a11y_text_mac.inc"
#include "a11y_actions_mac.inc"

@implementation UiA11yElement

- (instancetype)initWithNodeId:(uint64_t)nid store:(UiA11yStore *)store {
    self = [super init];
    if (self) {
        _nodeId = nid;
        _store = store;
        _labelText = @"";
        _valueText = @"";
        _childList = [NSMutableArray array];
    }
    return self;
}

// Whether this is text that the control around it already says as its name or value.
- (BOOL)repeatsControl {
    if (self.roleRaw != UI_A11Y_ROLE_LABEL || self.valueText.length > 0) return NO;
    UiA11yElement *el = self.store.byId[@(self.parentId)];
    for (uint32_t depth = 0u; el && depth < A11Y_MAX_PARENT_DEPTH; depth++) {
        switch (el.roleRaw) {
            case UI_A11Y_ROLE_BUTTON:
            case UI_A11Y_ROLE_POP_UP:
            case UI_A11Y_ROLE_LINK:
            case UI_A11Y_ROLE_DISCLOSURE:
                return [el.labelText isEqualToString:self.labelText] || [el.valueText isEqualToString:self.labelText];
            case UI_A11Y_ROLE_GROUP: break;
            default:                 return NO;
        }
        el = el.parentId != 0uLL ? self.store.byId[@(el.parentId)] : nil;
    }
    return NO;
}

// A box that only lays things out says nothing, nor does text without words or with those of its control. Its
// children count as its parent's.
- (BOOL)isPlainGroup {
    if (self.repeatsControl) return YES;
    return (self.roleRaw == UI_A11Y_ROLE_GROUP || self.roleRaw == UI_A11Y_ROLE_LABEL) && self.labelText.length == 0 && self.valueText.length == 0
        && (self.flagsRaw & (UI_A11Y_FLAG_HAS_MENU | UI_A11Y_FLAG_MENU_BUTTON)) == 0u && !self.isAccessibilityFocused;
}

- (void)addExposedTo:(NSMutableArray *)out {
    if (!self.isLeftOut) { [out addObject:self]; return; }
    if (self.isTextRow) {
        if (self.rowWords.length > 0) [out addObject:[self part:UI_A11Y_PART_WORDS]];
        [out addObjectsFromArray:self.readChildren];
        return;
    }
    for (UiA11yElement *child in self.childList) [child addExposedTo:out];
}

- (BOOL)isLeftOut { return self.isPlainGroup || self.isTextRow; }

- (BOOL)isAccessibilityElement { return !self.isLeftOut; }

// What it is in. AppKit announces a window or a sheet, and a dialog in our window is neither.
- (UiA11yElement *)dialog {
    UiA11yElement *el = self;
    for (uint32_t depth = 0u; el && depth < A11Y_MAX_PARENT_DEPTH; depth++) {
        if (el.roleRaw == UI_A11Y_ROLE_DIALOG) return el;
        el = el.parentId != 0uLL ? self.store.byId[@(el.parentId)] : nil;
    }
    return nil;
}

- (NSAccessibilityRole)accessibilityRole {
    somebody_asked();
    if (self.isTable) return NSAccessibilityTableRole;
    if (self.isTextList) return NSAccessibilityGroupRole;
    if (self.isPopUpButton) return NSAccessibilityPopUpButtonRole;
    if (self.roleRaw == UI_A11Y_ROLE_BUTTON && (self.flagsRaw & UI_A11Y_FLAG_MENU_BUTTON) != 0u) return NSAccessibilityMenuButtonRole;
    return ns_role_for(self.roleRaw);
}

- (BOOL)isPopUpButton {
    const uint8_t both = UI_A11Y_FLAG_HAS_MENU | UI_A11Y_FLAG_MENU_BUTTON;
    return self.roleRaw == UI_A11Y_ROLE_BUTTON && (self.flagsRaw & both) == both;
}

// The choice of a pop-up button is its value, and is its label too unless the app gave both.
- (BOOL)labelIsChoice {
    return self.isPopUpButton && (self.valueText.length == 0 || [self.valueText isEqualToString:self.labelText]);
}

- (NSAccessibilitySubrole)accessibilitySubrole {
    if (self.roleRaw == UI_A11Y_ROLE_LIST_ITEM) return NSAccessibilityTableRowSubrole;
    if (self.roleRaw == UI_A11Y_ROLE_DIALOG) return NSAccessibilityDialogSubrole;
    if (self.roleRaw == UI_A11Y_ROLE_SWITCH) return NSAccessibilitySwitchSubrole;
    if (self.roleRaw == UI_A11Y_ROLE_SEARCH_FIELD) return NSAccessibilitySearchFieldSubrole;
    if (self.roleRaw == UI_A11Y_ROLE_SECRET_FIELD) return NSAccessibilitySecureTextFieldSubrole;
    return nil;
}

- (NSString *)accessibilityRoleDescription {
    if (self.roleRaw == UI_A11Y_ROLE_HEADING) return @"heading";
    if (self.roleRaw == UI_A11Y_ROLE_DIALOG) return @"dialog";
    return NSAccessibilityRoleDescription(self.accessibilityRole, self.accessibilitySubrole);
}

- (BOOL)hasPlace { return self.setSize > 0u && self.posInSet > 0u; }

// "3 of 10" for a menu's row, which is a button and has no index. What is in any other list has one.
- (NSString *)placeText {
    if (!self.hasPlace || self.roleRaw != UI_A11Y_ROLE_BUTTON) return nil;
    return [NSString stringWithFormat:@"%u of %u", self.posInSet, self.setSize];
}

// Avoid duplicate VoiceOver speech: buttons speak via accessibilityTitle, static text
// speaks via accessibilityValue when valueText is empty, and matching
// labelText/valueText pairs are exposed only once.
- (NSString *)accessibilityLabel { return self.isItemRow ? nil : self.spokenLabel; }
- (NSString *)spokenLabel {
    if (self.labelText.length == 0) return nil;
    // The label of something to type in carries its placeholder on a second line.
    if (self.isText) return [self.labelText componentsSeparatedByString:@"\n"].firstObject;
    if (self.roleRaw == UI_A11Y_ROLE_BUTTON) return nil;
    // A switch speaks its label through accessibilityTitle and its state through the @0/@1 value.
    if (self.roleRaw == UI_A11Y_ROLE_SWITCH) return nil;
    if (self.roleRaw == UI_A11Y_ROLE_LABEL && self.valueText.length == 0) return nil;
    if (self.valueText.length > 0 && [self.labelText isEqualToString:self.valueText]) return nil;
    return self.labelText;
}

- (NSString *)accessibilityTitle {
    if (self.labelIsChoice) return nil;
    if ((self.roleRaw == UI_A11Y_ROLE_BUTTON || self.roleRaw == UI_A11Y_ROLE_SWITCH) &&
        self.labelText.length > 0) {
        return self.labelText;
    }
    return nil;
}

// The level of a heading has no property, only the attribute. AppKit asks for it here.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
#pragma clang diagnostic ignored "-Wdeprecated-implementations"
- (BOOL)hasLevel { return self.roleRaw == UI_A11Y_ROLE_HEADING && self.headingLevel > 0u; }
- (NSArray<NSAccessibilityAttributeName> *)accessibilityAttributeNames {
    NSArray *names = [super accessibilityAttributeNames];
    if (@available(macOS 26.0, *)) {
        if (self.hasLevel && heading_has_level_attribute()) return [names arrayByAddingObject:NSAccessibilityHeadingLevelAttribute];
    }
    return names;
}
- (id)accessibilityAttributeValue:(NSAccessibilityAttributeName)name {
    if (@available(macOS 26.0, *)) {
        if (self.hasLevel && heading_has_level_attribute() && [name isEqualToString:NSAccessibilityHeadingLevelAttribute]) return @(self.headingLevel);
    }
    return [super accessibilityAttributeValue:name];
}
#pragma clang diagnostic pop

// The place goes here when the value is taken.
- (NSString *)accessibilityHelp { return self.isItemRow ? nil : self.spokenHelp; }
- (NSString *)spokenHelp {
    NSString *place = self.ownValue ? self.placeText : nil;
    if (!place) return self.helpText;
    return self.helpText.length > 0 ? [NSString stringWithFormat:@"%@, %@", self.helpText, place] : place;
}

- (id)accessibilityValue {
    if (self.isItemRow) return nil;
    return self.isFirstText ? [NSString stringWithFormat:@"%@: %@", self.textRow.labelText, self.spokenValue] : self.spokenValue;
}
- (id)spokenValue {
    return self.ownValue ?: self.placeText;
}

- (id)ownValue {
    if (self.labelIsChoice) return self.labelText;
    if (self.roleRaw == UI_A11Y_ROLE_HEADING) return self.hasLevel && !heading_has_level_attribute() ? @(self.headingLevel) : nil;
    // A check box value is always an explicit NSNumber: 0 = off, 1 = on, 2 = mixed.
    if (self.roleRaw == UI_A11Y_ROLE_SWITCH || self.roleRaw == UI_A11Y_ROLE_CHECK_BOX) {
        if ((self.flagsRaw & UI_A11Y_FLAG_CHECKED) != 0u) return @1;
        if ([self.valueText isEqualToString:@"mixed"]) return @2;
        return @0;
    }
    if (self.valueText.length > 0) {
        if (self.roleRaw == UI_A11Y_ROLE_BUTTON && [self.valueText isEqualToString:self.labelText]) {
            return (self.flagsRaw & UI_A11Y_FLAG_CHECKED) != 0u ? @1 : nil;
        }
        // A range is a number to VoiceOver, from 0 to 100. So is the place of a splitter, in points.
        if (self.isRange || self.roleRaw == UI_A11Y_ROLE_SPLITTER) {
            return @(self.valueText.doubleValue);
        }
        return self.valueText;
    }
    if (self.roleRaw == UI_A11Y_ROLE_RADIO || self.roleRaw == UI_A11Y_ROLE_DISCLOSURE) {
        return (self.flagsRaw & (UI_A11Y_FLAG_CHECKED | UI_A11Y_FLAG_SELECTED | UI_A11Y_FLAG_EXPANDED)) != 0u ? @1 : @0;
    }
    if (self.roleRaw == UI_A11Y_ROLE_LABEL) {
        return self.labelText.length > 0 ? self.labelText : nil;
    }
    if ((self.flagsRaw & UI_A11Y_FLAG_CHECKED) != 0u) return @1;
    return nil;
}

// The OS may retain a removed object across a later reuse of the same id.
- (void)invalidateElement {
    self.store = nil;
    self.flagsRaw = UI_A11Y_FLAG_DISABLED;
    [self.childList removeAllObjects];
}

- (BOOL)isAccessibilityEnabled {
    return (self.flagsRaw & UI_A11Y_FLAG_DISABLED) == 0u;
}

- (BOOL)isAccessibilitySelected {
    return (self.flagsRaw & UI_A11Y_FLAG_SELECTED) != 0u;
}

- (BOOL)opens {
    return (self.flagsRaw & (UI_A11Y_FLAG_EXPANDED | UI_A11Y_FLAG_COLLAPSED)) != 0u;
}

- (BOOL)isAccessibilityExpanded {
    return (self.flagsRaw & UI_A11Y_FLAG_EXPANDED) != 0u;
}

- (BOOL)isAccessibilityFocused {
    UiA11yStore *st = self.store;
    return st != nil && !st.away && st.focusId == self.nodeId && self.nodeId != 0uLL;
}

- (NSInteger)accessibilityNumberOfCharacters {
    return (NSInteger)self.valueText.length;
}

- (NSRange)accessibilitySelectedTextRange {
    NSView *view = self.store.hostView;
    if (![self isText] || !self.isAccessibilityFocused ||
        ![view conformsToProtocol:@protocol(NSTextInputClient)]) return NSMakeRange(NSNotFound, 0);
    NSRange r = [(id<NSTextInputClient>)view selectedRange];
    // The host value excludes a marked, provisional replacement.
    if (r.location > self.valueText.length) return NSMakeRange(NSNotFound, 0);
    return NSMakeRange(r.location, MIN(r.length, self.valueText.length - r.location));
}

- (NSString *)accessibilitySelectedText {
    NSRange r = [self accessibilitySelectedTextRange];
    return r.location == NSNotFound ? nil : [self.valueText substringWithRange:r];
}

- (void)setAccessibilityFocused:(BOOL)focused {
    if (!focused) return;
    UiA11yStore *st = self.store;
    if (!st) return;
    // VoiceOver focuses whatever its cursor gets to, which is also how a list knows to scroll along.
    [st emitAction:UI_A11Y_ACT_VOICE nodeId:self.nodeId];
    [st emitAction:UI_A11Y_ACT_FOCUS nodeId:self.nodeId];
}

// VoiceOver takes the index of a row as its place in `accessibilityRows`, which has the drawn rows alone.
- (NSInteger)accessibilityIndex {
    if (self.isRow) return (NSInteger)[self.store.byId[@(self.parentId)].rowElements indexOfObjectIdenticalTo:self.rowElement];
    return self.posInSet > 0u ? (NSInteger)(self.posInSet - 1u) : 0;
}

- (NSInteger)accessibilityRowCount {
    if (self.isTable) return (NSInteger)self.rowElements.count;
    if (self.roleRaw == UI_A11Y_ROLE_LIST && self.childList.count > 0) {
        for (UiA11yElement *child in self.childList) {
            if (child.setSize > 0u) return (NSInteger)child.setSize;
        }
        return (NSInteger)self.childList.count;
    }
    return 0;
}

- (NSArray *)accessibilitySelectedChildren {
    return [[self accessibilityChildren] filteredArrayUsingPredicate:
        [NSPredicate predicateWithBlock:^BOOL(id child, NSDictionary *bindings) {
            (void)bindings;
            return [child isAccessibilitySelected];
        }]];
}

- (id)accessibilityParent {
    if (self.isRow && self.roleRaw == UI_A11Y_ROLE_HEADING) return [self part:UI_A11Y_PART_CELL];
    UiA11yElement *parent = self.exposedParent;
    if (parent) return parent.isItemRow ? [parent part:UI_A11Y_PART_CELL] : parent;
    return self.store.container ?: self.store.hostView;
}

- (UiA11yElement *)exposedParent {
    UiA11yStore *st = self.store;
    if (!st) return nil;
    UiA11yElement *el = self;
    for (uint32_t depth = 0u; el.parentId != 0uLL && depth < A11Y_MAX_PARENT_DEPTH; depth++) {
        UiA11yElement *p = st.byId[@(el.parentId)];
        if (!p || p == el) break;
        if (!p.isLeftOut) return p;
        el = p;
    }
    return nil;
}

- (NSArray *)accessibilityChildren {
    if (self.isItemRow) return @[[self part:UI_A11Y_PART_CELL]];
    if (!self.isTable) return self.exposedChildren;
    NSMutableArray *out = [NSMutableArray array];
    for (UiA11yElement *child in self.exposedChildren) [out addObject:child.isRow ? child.rowElement : child];
    [out addObject:[self part:UI_A11Y_PART_COLUMN]];
    return out;
}

- (NSArray *)accessibilityVisibleChildren { return self.isItemRow ? self.accessibilityChildren : nil; }
// VoiceOver would go by where things are, and the list of a chat lies under the message field too.
- (NSArray *)accessibilityChildrenInNavigationOrder { return self.accessibilityChildren; }

- (NSArray *)exposedChildren {
    NSMutableArray *out = [NSMutableArray arrayWithCapacity:self.childList.count];
    for (UiA11yElement *child in self.childList) [child addExposedTo:out];
    return out;
}

- (NSRect)accessibilityFrame {
    UiA11yStore *st = self.store;
    return st ? [st screenFrameForElement:self] : NSZeroRect;
}

- (BOOL)accessibilityPerformPress {
    if ((self.flagsRaw & UI_A11Y_FLAG_DISABLED) != 0u) return NO;
    UiA11yStore *st = self.store;
    if (!st) return NO;
    [st emitAction:UI_A11Y_ACT_PRESS nodeId:self.nodeId];
    return YES;
}

- (id)accessibilityHitTest:(NSPoint)point {
    NSArray<UiA11yElement *> *kids = self.childList;
    for (NSInteger i = (NSInteger)kids.count - 1; i >= 0; i--) {
        UiA11yElement *child = kids[(NSUInteger)i];
        id hit = [child accessibilityHitTest:point];
        if (hit) return hit;
    }
    if (!NSPointInRect(point, [self accessibilityFrame])) return nil;
    if (self.isTextRow && self.rowWords.length > 0) return [self part:UI_A11Y_PART_WORDS];
    if (self.isLeftOut) return nil;
    return self.isItemRow ? [self part:UI_A11Y_PART_CELL] : self;
}

@end

static uint64_t next_update_seq(UiA11yStore *st) {
    st.updateSeq += 1uLL;
    if (st.updateSeq == 0uLL) {
        for (UiA11yElement *el in st.byId.allValues) {
            el.seenSeq = 0uLL;
            el.addedSeq = 0uLL;
        }
        st.updateSeq = 1uLL;
    }
    return st.updateSeq;
}

// AppKit names one for rows, and a disclosure triangle has its state as its value. WebKit sends the last to
// VoiceOver for any other element.
static NSAccessibilityNotificationName opened_notification(UiA11yElement *el) {
    if (el.roleRaw == UI_A11Y_ROLE_DISCLOSURE) return NSAccessibilityValueChangedNotification;
    if (el.roleRaw != UI_A11Y_ROLE_LIST_ITEM) return @"AXExpandedChanged";
    return el.isAccessibilityExpanded ? NSAccessibilityRowExpandedNotification : NSAccessibilityRowCollapsedNotification;
}

@implementation UiA11yStore

- (instancetype)initWithView:(NSView *)view cb:(UiA11yActionCb)cb ctx:(void *)ctx {
    self = [super init];
    if (self) {
        _hostView = view;
        _actionCb = cb;
        _actionCtx = ctx;
        _uiScale = 1.0f;
        _focusId = 0uLL;
        _updateSeq = 0uLL;
        _byId = [NSMutableDictionary dictionary];
        _order = [NSMutableArray array];
        _roots = [NSMutableArray array];
    }
    return self;
}

- (NSRect)viewFrameForElement:(UiA11yElement *)el {
    double ax = isfinite(el.relX) ? (double)el.relX : 0.0;
    double ay = isfinite(el.relY) ? (double)el.relY : 0.0;
    uint64_t pid = el.parentId;
    uint32_t depth = 0u;
    while (pid != 0uLL && depth < A11Y_MAX_PARENT_DEPTH) {
        UiA11yElement *p = self.byId[@(pid)];
        if (!p || p == el) break;
        if (isfinite(p.relX)) ax += (double)p.relX;
        if (isfinite(p.relY)) ay += (double)p.relY;
        pid = p.parentId;
        depth++;
    }
    double rw = (isfinite(el.relW) && el.relW > 0.0f) ? (double)el.relW : 0.0;
    double rh = (isfinite(el.relH) && el.relH > 0.0f) ? (double)el.relH : 0.0;
    double sc = (isfinite(self.uiScale) && self.uiScale > 0.0f) ? (double)self.uiScale : 1.0;
    return NSMakeRect(self.origin.x + ax * sc, self.origin.y + ay * sc, rw * sc, rh * sc);
}

- (NSRect)screenFrameForElement:(UiA11yElement *)el {
    NSRect vr = [self viewFrameForElement:el];
    NSView *view = self.hostView;
    if (!view || !view.window) return vr;
    NSRect wr = [view convertRect:vr toView:nil];
    return [view.window convertRectToScreen:wr];
}

- (void)emitAction:(uint32_t)action nodeId:(uint64_t)nodeId {
    if (self.actionCb && nodeId != 0uLL) {
        self.actionCb(self.actionCtx, action, nodeId);
    }
}

// Blood normally sends a forest in declaration order. A parent on the active path
// must precede its child, which proves acyclicity without a second walk. The order
// array retains every element while we replace child lists. A partial update may
// legitimately put a parent later (or omit it); rebuild from scratch in that case.
- (BOOL)linkPreorder {
    UiA11yElement *path[A11Y_MAX_PARENT_DEPTH];
    NSUInteger depth = 0;
    [self.roots removeAllObjects];
    for (UiA11yElement *el in self.order) {
        uint64_t parent = el.parentId;
        if (!parent) {
            depth = 0;
        } else {
            while (depth && path[depth - 1].nodeId != parent) depth--;
            if (!depth) return NO;
        }
        if (depth == A11Y_MAX_PARENT_DEPTH) return NO;
        [el.childList removeAllObjects];
        if (depth) [path[depth - 1].childList addObject:el];
        else [self.roots addObject:el];
        path[depth++] = el;
    }
    return YES;
}

- (void)rebuildLinks {
    if ([self linkPreorder]) return;
    [self.roots removeAllObjects];
    for (UiA11yElement *el in self.order) {
        [el.childList removeAllObjects];
        el.visitState = 0u;
    }
    // O(N) 3-color parent-chain cycle detection (0 = unvisited, 1 = active path, 2 = acyclic).
    // Clears parentId on the broken edge so accessibilityParent and screenFrameForElement: never loop,
    // while leaving unresolved (not-yet-inserted) parentIds intact for future incremental updates.
    NSMutableArray<UiA11yElement *> *path = [NSMutableArray array];
    for (UiA11yElement *start in self.order) {
        UiA11yElement *cur = start;
        if (cur.visitState == 2u) continue;
        [path removeAllObjects];
        while (cur && cur.visitState == 0u) {
            cur.visitState = 1u;
            [path addObject:cur];
            cur = (cur.parentId != 0uLL) ? self.byId[@(cur.parentId)] : nil;
        }
        if (cur && cur.visitState == 1u) {
            cur.parentId = 0uLL;
        }
        for (UiA11yElement *visited in path.reverseObjectEnumerator) {
            visited.visitState = 2u;
            UiA11yElement *above = visited.parentId != 0uLL ? self.byId[@(visited.parentId)] : nil;
            visited.depth = above ? above.depth + 1u : 0u;
            if (visited.depth < A11Y_MAX_DEPTH) continue;
            visited.parentId = 0uLL;
            visited.depth = 0u;
        }
    }
    // Link children in strict declaration order (never hash-sorted by nodeId).
    for (UiA11yElement *el in self.order) {
        UiA11yElement *p = (el.parentId != 0uLL) ? self.byId[@(el.parentId)] : nil;
        if (p && p != el) {
            [p.childList addObject:el];
        } else {
            [self.roots addObject:el];
        }
    }
}

@end

struct UiMacA11y {
    // Retained UiA11yStore via CFBridgingRetain so no ARC strong pointers sit inside calloc memory.
    void *store_ref;
};

static inline UiA11yStore *store_of(UiMacA11y *a) {
    return (a && a->store_ref) ? (__bridge UiA11yStore *)a->store_ref : nil;
}

UiMacA11y *ui_mac_a11y_create(void *ns_view_or_null, UiA11yActionCb cb, void *ctx) {
    UiMacA11y *a = calloc(1, sizeof(UiMacA11y));
    if (!a) return NULL;
    @autoreleasepool {
        NSView *view = ns_view_or_null ? (__bridge NSView *)ns_view_or_null : nil;
        UiA11yStore *st = [[UiA11yStore alloc] initWithView:view cb:cb ctx:ctx];
        a->store_ref = (void *)CFBridgingRetain(st);
    }
    return a;
}

void ui_mac_a11y_set_ui_scale(UiMacA11y *a, float ui_scale) {
    UiA11yStore *st = store_of(a);
    if (!st || !isfinite(ui_scale) || !(ui_scale > 0.0f)) return;
    st.uiScale = ui_scale;
}

static bool announce(NSView *view, NSString *words, NSAccessibilityPriorityLevel priority) {
    if (!view.window || words.length == 0) return false;
    NSDictionary *info = @{ NSAccessibilityAnnouncementKey: words, NSAccessibilityPriorityKey: @(priority) };
    NSAccessibilityPostNotificationWithUserInfo(view.window, NSAccessibilityAnnouncementRequestedNotification, info);
    return true;
}

// What has the keyboard is news too, and VoiceOver would drop words that come right before or with it.
static void announce_soon(NSView *view, NSString *words) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * (int64_t)NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        announce(view, words, NSAccessibilityPriorityMedium);
    });
}

bool ui_mac_a11y_update(
    UiMacA11y *a,
    const UiA11yNode *nodes, uint64_t node_count,
    const uint64_t *removed, uint64_t removed_count,
    const uint8_t *text_bytes, uint64_t text_len,
    uint64_t focus_id, bool focus_changed
) {
    UiA11yStore *st = store_of(a);
    if (!st) return false;
    if (node_count > 0 && !nodes) return false;
    if (removed_count > 0 && !removed) return false;
    @autoreleasepool {
        uint64_t prev_focus = st.focusId;
        UiA11yElement *prev_focus_el = (prev_focus != 0uLL) ? st.byId[@(prev_focus)] : nil;
        bool structure_changed = false;
        bool bounds_changed = false;
        NSMutableIndexSet *deleted = nil;
        for (uint64_t i = 0; i < removed_count; i++) {
            NSNumber *key = @(removed[i]);
            UiA11yElement *el = st.byId[key];
            if (el) {
                if (!deleted) deleted = [NSMutableIndexSet indexSet];
                [deleted addIndex:el.orderIndex];
                [el invalidateElement];
                [st.byId removeObjectForKey:key];
                structure_changed = true;
            }
            if (st.focusId == removed[i]) st.focusId = 0uLL;
        }
        if (deleted) {
            NSMutableArray<UiA11yElement *> *order = st.order;
            [order removeObjectsAtIndexes:deleted];
            for (NSUInteger i = deleted.firstIndex; i < order.count; i++) order[i].orderIndex = i;
        }

        NSView *view = st.hostView;
        NSMutableArray<UiA11yElement *> *title_changed_els = nil;
        NSMutableArray<UiA11yElement *> *value_changed_els = nil;
        NSMutableArray<UiA11yElement *> *selected_els = nil;
        NSMutableArray<UiA11yElement *> *opened_els = nil;
        uint64_t seq = next_update_seq(st);
        NSUInteger distinct_count = 0;
        bool has_new = false;
        bool existing_reordered = false;
        bool full_reordered = false;
        NSUInteger prev_existing_idx = 0;
        bool have_prev_existing = false;
        NSUInteger prev_any_idx = 0;
        bool have_prev_any = false;

        for (uint64_t i = 0; i < node_count; i++) {
            const UiA11yNode *n = &nodes[i];
            if (n->id == 0uLL) continue;
            NSNumber *key = @(n->id);
            UiA11yElement *el = st.byId[key];
            bool is_new = (el == nil);
            if (is_new) {
                has_new = true;
                el = [[UiA11yElement alloc] initWithNodeId:n->id store:st];
                el.orderIndex = st.order.count;
                el.addedSeq = seq;
                st.byId[key] = el;
                [st.order addObject:el];
                structure_changed = true;
            } else if (el.parentId != n->parent) {
                structure_changed = true;
            }
            if (el.seenSeq != seq) {
                el.seenSeq = seq;
                distinct_count++;
                NSUInteger idx = el.orderIndex;
                if (!is_new) {
                    if (have_prev_existing && idx < prev_existing_idx) existing_reordered = true;
                    prev_existing_idx = idx;
                    have_prev_existing = true;
                }
                if (have_prev_any && idx < prev_any_idx) full_reordered = true;
                prev_any_idx = idx;
                have_prev_any = true;
            }
            NSString *next_label = utf8_slice(text_bytes, text_len, n->label_at, n->label_len);
            // `View.describe_help` puts the help after the name.
            NSRange help = [next_label rangeOfString:@"\x1f"];
            NSString *next_help = help.location == NSNotFound ? nil : [next_label substringFromIndex:NSMaxRange(help)];
            if (next_help) next_label = [next_label substringToIndex:help.location];
            NSString *next_value = utf8_slice(text_bytes, text_len, n->value_at, n->value_len);
            if (view && (n->flags & UI_A11Y_FLAG_SELECTED) && (is_new || !(el.flagsRaw & UI_A11Y_FLAG_SELECTED))) {
                if (!selected_els) selected_els = [NSMutableArray array];
                [selected_els addObject:el];
            }
            if (!is_new) {
                if (el.relX != n->x || el.relY != n->y || el.relW != n->w || el.relH != n->h ||
                    el.roleRaw != n->role) {
                    bounds_changed = true;
                }
                if (view) {
                    bool label_diff = ![el.labelText isEqualToString:next_label];
                    bool value_diff = ![el.valueText isEqualToString:next_value];
                    bool checked_diff = ((el.flagsRaw ^ n->flags) & UI_A11Y_FLAG_CHECKED) != 0u;
                    if ((n->role == UI_A11Y_ROLE_BUTTON || n->role == UI_A11Y_ROLE_SWITCH ||
                         n->role == UI_A11Y_ROLE_HEADING) && label_diff) {
                        if (!title_changed_els) title_changed_els = [NSMutableArray array];
                        [title_changed_els addObject:el];
                    }
                    if (((el.flagsRaw ^ n->flags) & UI_A11Y_FLAG_EXPANDED) != 0u) {
                        if (!opened_els) opened_els = [NSMutableArray array];
                        [opened_els addObject:el];
                    }
                    bool static_text_diff = n->role == UI_A11Y_ROLE_LABEL && label_diff && next_value.length == 0;
                    if (value_diff || checked_diff || static_text_diff) {
                        if (!value_changed_els) value_changed_els = [NSMutableArray array];
                        [value_changed_els addObject:el];
                    }
                }
            }
            el.parentId = n->parent;
            el.roleRaw = n->role;
            el.flagsRaw = n->flags;
            el.canPress = (n->acts & UI_A11Y_CAN_PRESS) != 0u;
            el.headingLevel = n->level;
            el.relX = n->x;
            el.relY = n->y;
            el.relW = n->w;
            el.relH = n->h;
            el.posInSet = n->pos_in_set;
            el.setSize = n->set_size;
            el.labelText = next_label;
            el.valueText = next_value;
            el.helpText = next_help;
        }

        if (distinct_count == st.order.count && full_reordered) {
            uint64_t rseq = next_update_seq(st);
            NSMutableArray<UiA11yElement *> *rebuilt = [NSMutableArray arrayWithCapacity:st.order.count];
            for (uint64_t i = 0; i < node_count; i++) {
                if (nodes[i].id == 0uLL) continue;
                NSNumber *k = @(nodes[i].id);
                UiA11yElement *el = st.byId[k];
                if (!el || el.seenSeq == rseq) continue;
                el.seenSeq = rseq;
                el.orderIndex = rebuilt.count;
                [rebuilt addObject:el];
            }
            st.order = rebuilt;
            structure_changed = true;
        } else if (existing_reordered || full_reordered) {
            if (existing_reordered) {
                NSMutableArray<NSNumber *> *slots = [NSMutableArray array];
                for (NSUInteger idx = 0; idx < st.order.count; idx++) {
                    UiA11yElement *el = st.order[idx];
                    if (el && el.seenSeq == seq && el.addedSeq != seq) {
                        [slots addObject:@(idx)];
                    }
                }
                uint64_t eseq = next_update_seq(st);
                NSUInteger out_pos = 0;
                for (uint64_t i = 0; i < node_count && out_pos < slots.count; i++) {
                    if (nodes[i].id == 0uLL) continue;
                    NSNumber *k = @(nodes[i].id);
                    UiA11yElement *el = st.byId[k];
                    if (!el || el.addedSeq == seq || el.seenSeq == eseq) continue;
                    el.seenSeq = eseq;
                    NSUInteger slot = slots[out_pos++].unsignedIntegerValue;
                    st.order[slot] = el;
                    el.orderIndex = slot;
                }
            }
            if (has_new && full_reordered) {
                uint64_t nseq = next_update_seq(st);
                NSMutableDictionary<NSNumber *, NSMutableArray<UiA11yElement *> *> *before = [NSMutableDictionary dictionary];
                NSMutableArray<UiA11yElement *> *pending_new = [NSMutableArray array];
                for (uint64_t i = 0; i < node_count; i++) {
                    if (nodes[i].id == 0uLL) continue;
                    NSNumber *k = @(nodes[i].id);
                    UiA11yElement *el = st.byId[k];
                    if (!el || el.seenSeq == nseq) continue;
                    el.seenSeq = nseq;
                    if (el.addedSeq == seq) {
                        [pending_new addObject:el];
                    } else if (pending_new.count > 0) {
                        before[k] = pending_new;
                        pending_new = [NSMutableArray array];
                    }
                }
                NSMutableArray<UiA11yElement *> *rebuilt = [NSMutableArray arrayWithCapacity:st.order.count];
                for (UiA11yElement *el in st.order) {
                    if (el.addedSeq == seq) continue;
                    for (UiA11yElement *added in before[@(el.nodeId)]) {
                        added.orderIndex = rebuilt.count;
                        [rebuilt addObject:added];
                    }
                    el.orderIndex = rebuilt.count;
                    [rebuilt addObject:el];
                }
                for (UiA11yElement *added in pending_new) {
                    added.orderIndex = rebuilt.count;
                    [rebuilt addObject:added];
                }
                st.order = rebuilt;
            }
            structure_changed = true;
        }

        if (structure_changed) [st rebuildLinks];

        uint64_t next_focus = st.focusId;
        if (focus_changed) {
            next_focus = (focus_id != 0uLL && st.byId[@(focus_id)] != nil) ? focus_id : 0uLL;
        }
        st.focusId = next_focus;
        UiA11yElement *next_focus_el = (next_focus != 0uLL) ? st.byId[@(next_focus)] : nil;
        bool did_focus_change = (next_focus != prev_focus) || (next_focus_el != prev_focus_el);

        if (view) {
            if (structure_changed || bounds_changed) {
                NSAccessibilityPostNotification(view, NSAccessibilityLayoutChangedNotification);
            }
            for (UiA11yElement *tel in title_changed_els) {
                NSAccessibilityPostNotification(tel, NSAccessibilityTitleChangedNotification);
            }
            for (UiA11yElement *vel in value_changed_els) {
                id teller = vel.isItemRow || vel.isTextRow ? (id)[vel part:UI_A11Y_PART_WORDS] : (id)vel;
                NSAccessibilityPostNotification(teller, NSAccessibilityValueChangedNotification);
            }
            for (UiA11yElement *oel in opened_els) {
                NSAccessibilityPostNotification(oel, opened_notification(oel));
            }
            // The arrow keys of a search move the selection of a list that doesn't have the focus. VoiceOver keeps
            // quiet about that, so it is told the words.
            for (UiA11yElement *sel in selected_els) {
                NSAccessibilityNotificationName changed = NSAccessibilitySelectedChildrenChangedNotification;
                if (sel.isRow) changed = NSAccessibilitySelectedRowsChangedNotification;
                NSAccessibilityPostNotification(sel.accessibilityParent, changed);
                if (next_focus_el.isText && sel.hasPlace) announce(view, sel.placedWords, NSAccessibilityPriorityMedium);
            }
            if (did_focus_change && !st.away) {
                UiA11yElement *dialog = next_focus_el.dialog;
                if (dialog.labelText.length > 0 && dialog.nodeId != st.dialogId) {
                    announce_soon(view, [dialog.labelText stringByAppendingString:@", dialog"]);
                }
                st.dialogId = dialog.nodeId;
                id target = next_focus_el ?: st.container ?: view;
                NSAccessibilityPostNotification(target, NSAccessibilityFocusedUIElementChangedNotification);
            }
        }
    }
    return true;
}

void ui_mac_a11y_answer(void) {
    enum { RECENT_NS = 500000000, MOST_NS = 8000000 };
    const uint64_t from = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    if (asked_at_ns == 0uLL || from > asked_at_ns + RECENT_NS) return;
    // The next question comes right after an answer. When none comes, nobody waits for one.
    while (clock_gettime_nsec_np(CLOCK_UPTIME_RAW) < from + MOST_NS) {
        if (CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.001, true) != kCFRunLoopRunHandledSource) return;
    }
}

bool ui_mac_a11y_announce(UiMacA11y *a, const uint8_t *text, uint64_t text_len, bool polite) {
    UiA11yStore *st = store_of(a);
    if (!st || !text || text_len == 0u) return false;
    @autoreleasepool {
        uint32_t clamped = text_len > UINT32_MAX ? UINT32_MAX : (uint32_t)text_len;
        NSString *words = utf8_slice(text, text_len, 0u, clamped);
        return announce(st.hostView, words, polite ? NSAccessibilityPriorityMedium : NSAccessibilityPriorityHigh);
    }
}

void *ui_mac_a11y_root_children(UiMacA11y *a) {
    UiA11yStore *st = store_of(a);
    if (!st) return NULL;
    // The tree is built once per question, and lives as long as the answer to it.
    NSMutableArray *out = [NSMutableArray arrayWithCapacity:st.roots.count];
    for (UiA11yElement *el in st.roots) [el addExposedTo:out];
    return (void *)CFAutorelease(CFBridgingRetain(out));
}

void ui_mac_a11y_place(UiMacA11y *a, void *container, float x, float y) {
    UiA11yStore *st = store_of(a);
    st.container = (__bridge id)container;
    st.origin = NSMakePoint((CGFloat)x, (CGFloat)y);
}

uint64_t ui_mac_a11y_count(UiMacA11y *a) { return store_of(a).byId.count; }

void ui_mac_a11y_set_away(UiMacA11y *a, bool away) { store_of(a).away = away; }

void *ui_mac_a11y_focused_element(UiMacA11y *a) {
    UiA11yStore *st = store_of(a);
    if (!st || st.away || st.focusId == 0uLL) return NULL;
    UiA11yElement *el = st.byId[@(st.focusId)];
    return el ? (__bridge void *)el : NULL;
}

void *ui_mac_a11y_focused_text(UiMacA11y *a) {
    UiA11yStore *st = store_of(a);
    UiA11yElement *el = st.focusId != 0uLL && !st.away ? st.byId[@(st.focusId)] : nil;
    return el.roleRaw == UI_A11Y_ROLE_TEXT_AREA ? (__bridge void *)el.valueText : NULL;
}

void *ui_mac_a11y_hit_test(UiMacA11y *a, float screen_x, float screen_y) {
    UiA11yStore *st = store_of(a);
    if (!st) return NULL;
    NSPoint pt = NSMakePoint((CGFloat)screen_x, (CGFloat)screen_y);
    NSArray<UiA11yElement *> *roots = st.roots;
    for (NSInteger i = (NSInteger)roots.count - 1; i >= 0; i--) {
        UiA11yElement *r = roots[(NSUInteger)i];
        id hit = [r accessibilityHitTest:pt];
        if (hit) return (__bridge void *)hit;
    }
    return NULL;
}

uint64_t ui_mac_a11y_node_count(UiMacA11y *a) {
    UiA11yStore *st = store_of(a);
    return st ? (uint64_t)st.byId.count : 0uLL;
}

void ui_mac_a11y_detach(UiMacA11y *a) {
    UiA11yStore *st = store_of(a);
    if (!st) return;
    st.hostView = nil;
    st.actionCb = NULL;
    st.actionCtx = NULL;
}

void ui_mac_a11y_destroy(UiMacA11y *a) {
    if (!a) return;
    @autoreleasepool {
        if (a->store_ref) {
            UiA11yStore *st = (UiA11yStore *)CFBridgingRelease(a->store_ref);
            a->store_ref = NULL;
            st.hostView = nil;
            st.actionCb = NULL;
            st.actionCtx = NULL;
            for (UiA11yElement *el in st.order) {
                [el invalidateElement];
            }
            [st.roots removeAllObjects];
            [st.order removeAllObjects];
            [st.byId removeAllObjects];
        }
    }
    free(a);
}
