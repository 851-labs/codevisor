#pragma once
#import <AppKit/AppKit.h>
#include <stdint.h>

@interface BloodTerminalSurface : NSView <NSTextInputClient>
@property(nonatomic) uint64_t host;
@property(nonatomic) BOOL passive;
@property(nonatomic, readonly) BOOL recentInput;
@property(nonatomic, readonly) BOOL capturesMouse;
+ (BOOL)prepare;
- (BOOL)attachDark:(BOOL)dark;
- (void)layoutTerminal;
- (void)receiveBytes:(NSData *)data replay:(BOOL)replay;
- (void)closeTerminal;
@property(nonatomic, readonly) uint16_t columns;
@property(nonatomic, readonly) uint16_t rows;
@property(nonatomic, readonly) BOOL overflow;
- (void)finishInput;
- (NSData *)takeLink;
- (BOOL)takeClear;
- (NSData *)takeInput:(NSUInteger)limit;
@end

@interface BloodDropTerminal : BloodTerminalSurface
- (BOOL)takeRestart;
@end

#ifdef BLOOD_TERMINAL_INTERNAL
#import <dispatch/dispatch.h>
#include "ghostty.h"

@interface BloodGhostty : NSObject
+ (BOOL)prepare;
- (instancetype)initWithCanvas:(NSView *)canvas dark:(BOOL)dark;
@property(nonatomic, readonly) ghostty_surface_t surface;
@property(nonatomic, strong, readonly) NSView *canvas;
@property(nonatomic, readonly) NSCursor *cursor;
@property(nonatomic, readonly) BOOL overflow;
- (void)setDark:(BOOL)dark;
- (void)releaseCommandClick:(ghostty_input_mods_e)mods;
- (NSData *)takeLink;
- (BOOL)clearShortcut:(NSEvent *)event;
- (void)cancelClear;
- (BOOL)takeClear;
- (void)pasteText:(NSString *)text;
- (void)receiveBytes:(NSData *)data replay:(BOOL)replay;
- (void)finishInput;
- (NSData *)takeInput:(NSUInteger)limit;
- (void)close;
@end

@interface BloodTerminalKeyboard : NSObject <NSTextInputClient>
- (instancetype)initWithView:(BloodTerminalSurface *)view terminal:(BloodGhostty *)terminal;
@property(nonatomic, readonly) BOOL interpreting;
- (BOOL)performKeyEquivalent:(NSEvent *)event;
- (BOOL)handleKeyDown:(NSEvent *)event;
- (void)keyUp:(NSEvent *)event;
- (void)flagsChanged:(NSEvent *)event;
- (void)reset;
@end

ghostty_input_mods_e BloodTerminalModifiers(NSEventModifierFlags flags);
#endif
