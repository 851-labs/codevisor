// What a11y_mac.m and its a11y_*_mac.inc files, which are ours, use of each other.
#pragma once

// What a table has around the node of a row, as in NSTableView: a cell in each row with its words as a text, and one
// column. VoiceOver reads what is in a cell, and never the name of the cell itself.
typedef enum { UI_A11Y_PART_ROW, UI_A11Y_PART_CELL, UI_A11Y_PART_WORDS, UI_A11Y_PART_COLUMN } UiA11yPartKind;
@interface UiA11yPart : NSAccessibilityElement
@property (nonatomic, weak) UiA11yElement *owner;
@property (nonatomic, assign) UiA11yPartKind kind;
@end

static NSAccessibilityActionName const SCROLL_TO_VISIBLE = @"AXScrollToVisible";
// What scroll views of AppKit have, and VoiceOver does for its keys that turn a page.
static NSAccessibilityActionName const PAGE_UP = @"AXScrollUpByPage";
static NSAccessibilityActionName const PAGE_DOWN = @"AXScrollDownByPage";

// A screen reader asks dozens of things for each step of its cursor, one after the other. They only get an answer while
// the app waits for events, which it hardly does while something moves. So it waits a little longer for who asks.
static uint64_t asked_at_ns;
static inline void somebody_asked(void) { asked_at_ns = clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

@interface UiA11yElement (Table)
- (UiA11yPart *)part:(UiA11yPartKind)kind;
- (BOOL)isTable;
- (BOOL)isTextList;
- (BOOL)isRow;
- (BOOL)isItemRow;
- (BOOL)isTextRow;
- (NSArray<UiA11yElement *> *)readChildren;
- (UiA11yElement *)textRow;
- (BOOL)isFirstText;
- (BOOL)isWhole;
- (NSString *)rowWords;
- (NSString *)placedWords;  // For a row that is chosen while the keyboard is elsewhere.
- (id)rowElement;
- (NSArray *)rowElements;
@end

@interface UiA11yElement (Text)
- (BOOL)isText;
- (NSView<UiTextGeometry> *)editor;
@end

@interface UiA11yElement (Actions) <NSAccessibilityCustomRotorItemSearchDelegate>
- (BOOL)isRange;
- (BOOL)steps;
- (BOOL)presses;
- (BOOL)hasMenu;
@end
