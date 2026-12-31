// What a11y_mac.m and its a11y_*_mac.inc files, which are ours, use of each other.
#pragma once

// What a table has around the node of a row, as in NSTableView: a cell in each row, and one column.
typedef enum { UI_A11Y_PART_ROW, UI_A11Y_PART_CELL, UI_A11Y_PART_COLUMN } UiA11yPartKind;
@interface UiA11yPart : NSAccessibilityElement
@property (nonatomic, weak) UiA11yElement *owner;
@property (nonatomic, assign) UiA11yPartKind kind;
@end

@interface UiA11yElement (Table)
- (UiA11yPart *)part:(UiA11yPartKind)kind;
- (BOOL)isTable;
- (BOOL)isRow;
- (BOOL)isItemRow;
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
