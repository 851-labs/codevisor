#import "browser_history.h"
#import "browser_address.h"
#import <CommonCrypto/CommonDigest.h>

static const NSUInteger historyLimit = 200;
static const NSUInteger resultLimit = 3;
static const NSUInteger maximumURL = 4096;

static BOOL privateQuery(NSString *string) {
    if (!string.length) return NO;
    NSString *query = string.stringByRemovingPercentEncoding.lowercaseString;
    if (!query || [query containsString:@"%"]) return YES;
    NSCharacterSet *separator = [NSCharacterSet characterSetWithCharactersInString:@"?&#;"];
    for (NSString *entry in [query componentsSeparatedByCharactersInSet:separator]) {
        NSString *key = [[entry componentsSeparatedByString:@"="].firstObject
            stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        if ([@[@"code", @"state", @"key", @"auth", @"samlresponse", @"samlrequest", @"ticket", @"sig",
            @"oauth_verifier", @"code_verifier", @"jwt", @"nonce", @"pass", @"session", @"session_state",
            @"sessionid", @"pwd", @"credential", @"client_secret", @"authorization"] containsObject:key]) return YES;
        for (NSString *part in @[@"token", @"password", @"apikey", @"api_key", @"api-key", @"signature",
                                 @"secret", @"access_key", @"credential"]) {
            if ([key containsString:part]) return YES;
        }
    }
    return NO;
}

static NSURL *safePage(NSString *address) {
    if (![address isKindOfClass:NSString.class] || !address.length || address.length > maximumURL) return nil;
    NSURL *raw = [NSURL URLWithString:address encodingInvalidCharacters:NO];
    if (!CodevisorWebAddress(raw)) return nil;
    NSURLComponents *parts = [NSURLComponents componentsWithURL:raw resolvingAgainstBaseURL:NO];
    if (!parts || privateQuery(parts.percentEncodedQuery) || privateQuery(parts.percentEncodedFragment)) return nil;
    return CodevisorTypedAddress(address);
}

static NSString *shortTitle(NSString *title, NSURL *url) {
    if (![title isKindOfClass:NSString.class] || title.length > 512 ||
        [title rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
        [title rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound)
        return url.host;
    NSString *text = [title stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    return text.length ? text : url.host;
}

@implementation CodevisorBrowserHistory {
    NSUserDefaults *_defaults;
    NSString *_key;
    NSDictionary *_untitled;
}

- (instancetype)initWithProfile:(NSString *)profile defaults:(NSUserDefaults *)defaults {
    if (!(self = [super init])) return nil;
    NSCharacterSet *hex = [NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"];
    if (![profile isKindOfClass:NSString.class] || profile.length != 64 ||
        [profile rangeOfCharacterFromSet:hex.invertedSet].location != NSNotFound || !defaults) return nil;
    _defaults = defaults;
    _key = [@"CodevisorBlood.browser.history." stringByAppendingString:profile];
    NSData *bytes = [_key dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
    _storeID = [[NSUUID alloc] initWithUUIDBytes:digest];
    return self;
}

- (NSArray *)visits {
    NSArray *data = [_defaults arrayForKey:_key];
    return data.count <= historyLimit ? data : nil;
}

- (void)recordURL:(NSURL *)url title:(NSString *)title {
    _untitled = nil;
    NSURL *page = safePage(url.absoluteString);
    if (!page) return;
    NSString *address = page.absoluteString;
    NSDictionary *visit = @{@"url": address, @"title": shortTitle(title, page)};
    if ([visit[@"title"] isEqual:page.host]) _untitled = visit;
    NSArray *previous = [self visits];
    if ([previous.firstObject isEqual:visit]) return;
    NSMutableArray *next = [NSMutableArray arrayWithObject:visit];
    for (NSDictionary *item in previous) {
        if (next.count >= historyLimit) break;
        if (![item isKindOfClass:NSDictionary.class] || item.count != 2 ||
            ![item[@"url"] isKindOfClass:NSString.class] || [item[@"url"] length] > maximumURL ||
            ![item[@"title"] isKindOfClass:NSString.class] || [item[@"title"] length] > 512 ||
            [item[@"url"] isEqual:address]) continue;
        [next addObject:item];
    }
    [_defaults setObject:next forKey:_key];
}

- (void)updateTitle:(NSString *)title forURL:(NSURL *)url {
    if (!_untitled || !title.length || ![url.absoluteString isEqual:_untitled[@"url"]]) return;
    NSString *text = shortTitle(title, url);
    if ([text isEqual:_untitled[@"title"]]) return;
    NSArray *visits = [self visits];
    NSUInteger index = [visits indexOfObject:_untitled];
    _untitled = nil;
    if (!visits || index == NSNotFound) return;
    NSMutableArray *updated = visits.mutableCopy;
    updated[index] = @{@"url": url.absoluteString, @"title": text};
    [_defaults setObject:updated forKey:_key];
}

- (NSArray *)matches:(NSString *)query {
    NSString *typed = [query stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (typed.length > maximumURL) return @[];
    NSMutableArray *prefix = [NSMutableArray array], *other = [NSMutableArray array];
    NSMutableSet *seen = [NSMutableSet set];
    for (NSDictionary *item in [self visits]) {
        if (![item isKindOfClass:NSDictionary.class]) continue;
        NSString *address = item[@"url"];
        NSString *title = item[@"title"];
        if (![address isKindOfClass:NSString.class] || address.length > maximumURL ||
            ![title isKindOfClass:NSString.class] || title.length > 512) continue;
        if (typed.length && ![address localizedCaseInsensitiveContainsString:typed] &&
            ![title localizedCaseInsensitiveContainsString:typed]) continue;
        NSURL *url = safePage(address);
        if (!url || ![address isEqual:url.absoluteString] || [seen containsObject:address]) continue;
        [seen addObject:address];
        NSString *shorter = [address substringFromIndex:url.scheme.length + 3];
        if ([shorter.lowercaseString hasPrefix:@"www."]) shorter = [shorter substringFromIndex:4];
        BOOL match = !typed.length || [address.lowercaseString hasPrefix:typed.lowercaseString] ||
            [shorter.lowercaseString hasPrefix:typed.lowercaseString];
        NSMutableArray *group = match ? prefix : other;
        if (group.count < resultLimit)
            [group addObject:@{@"title": shortTitle(title, url), @"url": address, @"completion": @(match && typed.length)}];
        if (prefix.count >= resultLimit) break;
    }
    [prefix addObjectsFromArray:other];
    return [prefix subarrayWithRange:NSMakeRange(0, MIN(prefix.count, resultLimit))];
}

- (void)clear {
    _untitled = nil;
    [_defaults removeObjectForKey:_key];
}

@end

@interface CodevisorHistoryRow : NSButton
@property(nonatomic, copy) NSDictionary *visit;
@property(nonatomic) BOOL selected;
@end

@implementation CodevisorHistoryRow

- (BOOL)acceptsFirstResponder { return NO; }

- (void)drawRect:(NSRect)dirty {
    BOOL selected = self.selected || self.highlighted;
    if (selected) {
        [NSColor.selectedContentBackgroundColor setFill];
        [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:6 yRadius:6] fill];
    }
    NSMutableParagraphStyle *style = [NSMutableParagraphStyle new];
    style.lineBreakMode = NSLineBreakByTruncatingTail;
    NSColor *primary = selected ? NSColor.alternateSelectedControlTextColor : NSColor.labelColor;
    NSColor *secondary = selected ? primary : NSColor.secondaryLabelColor;
    CGFloat width = MAX(1, NSWidth(self.bounds) - 20);
    [_visit[@"title"] drawInRect:NSMakeRect(10, self.isFlipped ? 5 : 22, width, 17) withAttributes:@{
        NSParagraphStyleAttributeName:style, NSFontAttributeName:[NSFont systemFontOfSize:13 weight:NSFontWeightMedium],
        NSForegroundColorAttributeName:primary}];
    [_visit[@"url"] drawInRect:NSMakeRect(10, self.isFlipped ? 23 : 5, width, 16) withAttributes:@{
        NSParagraphStyleAttributeName:style, NSFontAttributeName:[NSFont systemFontOfSize:11],
        NSForegroundColorAttributeName:secondary}];
}

@end

@implementation CodevisorAddressSuggestions {
    __weak NSTextField *_address;
    CodevisorBrowserHistory *_history;
    NSMutableArray<CodevisorHistoryRow *> *_rows;
    NSInteger _selected;
    NSString *_query;
    NSButton *_clear;
}

- (instancetype)initWithHistory:(CodevisorBrowserHistory *)history field:(NSTextField *)field {
    if (!(self = [super initWithFrame:NSZeroRect])) return nil;
    _address = field;
    _history = history;
    _rows = [NSMutableArray array];
    _clear = [NSButton buttonWithTitle:@"Clear History…" target:self action:@selector(confirmClear:)];
    _clear.bordered = NO;
    _clear.font = [NSFont systemFontOfSize:11];
    _clear.contentTintColor = NSColor.controlAccentColor;
    [self addSubview:_clear];
    self.hidden = YES;
    self.wantsLayer = YES;
    self.layer.cornerRadius = 9;
    self.layer.borderWidth = 1;
    self.clipsToBounds = YES;
    [self updateLayer];
    return self;
}

- (BOOL)wantsUpdateLayer { return YES; }

- (void)updateLayer {
    self.layer.backgroundColor = NSColor.controlBackgroundColor.CGColor;
    self.layer.borderColor = NSColor.separatorColor.CGColor;
}

- (void)hide {
    self.hidden = YES;
    _selected = -1;
    _query = nil;
    for (NSView *row in _rows) [row removeFromSuperview];
    [_rows removeAllObjects];
}

- (void)selectRow:(NSInteger)index {
    _selected = index;
    for (CodevisorHistoryRow *row in _rows) {
        row.selected = row.tag == index;
        row.needsDisplay = YES;
    }
}

- (void)show:(NSString *)query {
    [self hide];
    if (!_address.enabled || !_address.window || _address.hiddenOrHasHiddenAncestor) return;
    NSArray *matches = [_history matches:query];
    if (!matches.count) return;
    _query = [query copy];
    for (NSDictionary *visit in matches) {
        CodevisorHistoryRow *row = [[CodevisorHistoryRow alloc] initWithFrame:NSZeroRect];
        row.tag = (NSInteger)_rows.count;
        row.bordered = NO;
        row.visit = visit;
        row.toolTip = visit[@"url"];
        row.title = [NSString stringWithFormat:@"%@, %@", visit[@"title"], visit[@"url"]];
        row.accessibilityLabel = row.title;
        row.target = self;
        row.action = @selector(choose:);
        [_rows addObject:row];
        [self addSubview:row];
    }
    [self selectRow:[matches.firstObject[@"completion"] boolValue] ? 0 : -1];
    self.hidden = NO;
    [self place];
}

- (void)place {
    if (self.hidden) return;
    NSRect anchor = [self.superview convertRect:_address.bounds fromView:_address];
    CGFloat space = NSMinY(anchor) - 8;
    CGFloat available = NSWidth(self.superview.bounds) - 12;
    if (space < 58 || available < 150) { [self hide]; return; }
    CGFloat width = MIN(available, MAX(300, NSWidth(anchor)));
    CGFloat left = MAX(6, MIN(NSMinX(anchor), available + 6 - width));
    NSUInteger count = MIN(_rows.count, (NSUInteger)((space - 10) / 44));
    while (_rows.count > count) {
        [_rows.lastObject removeFromSuperview];
        [_rows removeLastObject];
    }
    if (_selected >= (NSInteger)count) [self selectRow:-1];
    _clear.hidden = space < 37 + count * 44;
    CGFloat height = 10 + count * 44 + (_clear.hidden ? 0 : 27);
    self.frame = NSMakeRect(left, NSMinY(anchor) - height - 4, width, height);
    for (CodevisorHistoryRow *row in _rows)
        row.frame = NSMakeRect(5, height - 5 - (row.tag + 1) * 44, width - 10, 44);
    _clear.frame = NSMakeRect(width - 128, 5, 120, 24);
}

- (void)choose:(CodevisorHistoryRow *)button {
    if (self.hidden || !_address.enabled || self.hiddenOrHasHiddenAncestor || ![_rows containsObject:button]) return;
    NSDictionary *visit = button.visit;
    if (![[_history matches:_query] containsObject:visit]) { [self hide]; return; }
    _address.stringValue = visit[@"url"];
    [self hide];
    [_address sendAction:_address.action to:_address.target];
}

- (BOOL)handle:(SEL)command {
    if (self.hidden || !_rows.count) return NO;
    if (command == @selector(cancelOperation:)) { [self hide]; return YES; }
    NSInteger count = (NSInteger)_rows.count;
    if (command == @selector(moveDown:) || command == @selector(moveUp:)) {
        BOOL down = command == @selector(moveDown:);
        NSInteger next = _selected < 0 ? (down ? 0 : count - 1) : (_selected + (down ? 1 : count - 1)) % count;
        [self selectRow:next];
        return YES;
    }
    if ((command == @selector(insertNewline:) || command == @selector(insertTab:)) && _selected >= 0) {
        [self choose:_rows[(NSUInteger)_selected]];
        return YES;
    }
    return NO;
}

- (void)confirmClear:(id)sender {
    if (sender != _clear || _clear.hidden || self.hiddenOrHasHiddenAncestor || !self.window || self.window.attachedSheet) return;
    [self hide];
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Clear Browsing History?";
    alert.informativeText = @"This removes addresses and titles from browser suggestions on this Mac. Website data and sign-ins stay in place.";
    [alert addButtonWithTitle:@"Cancel"];
    [alert addButtonWithTitle:@"Clear History"].hasDestructiveAction = YES;
    CodevisorBrowserHistory *history = _history;
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        if (result == NSAlertSecondButtonReturn) [history clear];
    }];
}

@end
