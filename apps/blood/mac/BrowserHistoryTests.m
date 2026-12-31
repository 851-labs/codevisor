#import "../browser_history.h"
#include <assert.h>

@interface TestPages : NSObject
@property(nonatomic) NSMutableDictionary *pages;
@property(nonatomic) NSUInteger requests;
@property(nonatomic, copy) NSString *selected;
@end

@implementation TestPages
- (instancetype)init {
    if (!(self = [super init])) return nil;
    _pages = [NSMutableDictionary dictionary];
    return self;
}
- (NSArray *)arrayForKey:(NSString *)key { return _pages[key]; }
- (void)setObject:(id)object forKey:(NSString *)key { _pages[key] = [object copy]; }
- (void)removeObjectForKey:(NSString *)key { [_pages removeObjectForKey:key]; }
- (void)go:(NSTextField *)sender {
    _requests++;
    self.selected = sender.stringValue;
}
@end

static NSString *profile(NSString *digit) {
    return [@"" stringByPaddingToLength:64 withString:digit startingAtIndex:0];
}

static CodevisorBrowserHistory *history(TestPages *defaults, NSString *key) {
    return [[CodevisorBrowserHistory alloc] initWithProfile:key defaults:(id)defaults];
}

static void checkIsolation(void) {
    TestPages *pages = [TestPages new];
    for (NSString *invalid in @[@"", @"x", profile(@"g"), profile(@"A"), @"../default", NSNull.null])
        assert(!history(pages, invalid));
    CodevisorBrowserHistory *a = history(pages, profile(@"a"));
    CodevisorBrowserHistory *b = history(pages, profile(@"b"));
    assert(a.storeID && b.storeID && ![a.storeID isEqual:b.storeID]);
    assert(!pages.pages.count && ![a matches:@""].count);
    NSURL *page = [NSURL URLWithString:@"http://127.0.0.1:49112/shortcuts"];
    NSURL *other = [NSURL URLWithString:@"https://example.org/"];
    CodevisorBrowserHistory *second = history(pages, profile(@"a"));
    [a recordURL:page title:nil];
    [a updateTitle:@"Wrong" forURL:other];
    [a updateTitle:@"Hidden\ntext" forURL:page];
    assert(![a matches:@"wrong"].count && ![a matches:@"hidden"].count);
    [second recordURL:other title:@"Newest"];
    [a updateTitle:@"Keyboard shortcuts" forURL:page];
    assert([second matches:@"keyboard"].count == 1);
    assert([[[second matches:@""].firstObject objectForKey:@"title"] isEqual:@"Newest"]);
    [a recordURL:page title:nil];
    [second recordURL:page title:@"Replaced"];
    [a updateTitle:@"Stale" forURL:page];
    assert(![second matches:@"stale"].count);
    [a recordURL:page title:nil];
    [second clear];
    [a updateTitle:@"After clearing" forURL:page];
    assert(![second matches:@""].count);
    [a recordURL:[NSURL URLWithString:@"https://example.com/files"] title:@"First"];
    assert([a matches:@""].count == 1);
    assert(![b matches:@""].count);
    CodevisorBrowserHistory *again = history(pages, profile(@"a"));
    assert([a.storeID isEqual:again.storeID]);
    assert([[[again matches:@"first"] firstObject][@"url"] isEqual:@"https://example.com/files"]);
    [again recordURL:[NSURL URLWithString:@"https://example.com/files"] title:@"Changed"];
    assert(![a matches:@"First"].count);
    assert([a matches:@"changed"].count == 1);
    assert([a matches:@""].count == 1);
    [b recordURL:[NSURL URLWithString:@"https://example.com/other"] title:@"Other"];
    [a clear];
    assert(![again matches:@""].count);
    assert([b matches:@""].count == 1 && pages.pages.count == 1);
}

static void checkPrivacy(void) {
    TestPages *pages = [TestPages new];
    CodevisorBrowserHistory *h = history(pages, profile(@"a"));
    [h recordURL:nil title:nil];
    for (NSString *url in @[@"file:///Library", @"about:blank", @"mailto:hello@example.com",
        @"https://user@example.com/", @"https://a:b@example.com/", @"http://localhost:99999/",
        @"https://example.com/?code=private", @"https://example.com/#a=1&STATE=no",
        @"https://example.com/?access_token=private", @"https://example.com/#id_TOKEN=no",
        @"https://example.com/?%73tate=123", @"https://example.com/?%2573tate=123",
        @"https://example.com/?refresh_token=123", @"https://example.com/#/login?oauth_token=123",
        @"https://example.com/?oauth_verifier=x", @"https://example.com/?code_verifier=x",
        @"https://example.com/#samlresponse=x", @"https://example.com/?session_state=x",
        @"https://example.com/?password=x", @"https://example.com/?api_key=123",
        @"https://example.com/?file=s&X-Amz-Signature=abc", @"https://example.com/?sig=xyz",
        @"https://example.com/?next=https%3A%2F%2Fexample.com%2F%3Ftoken%3Dprivate"])
        [h recordURL:[NSURL URLWithString:url] title:@"Must never appear"];
    assert(!pages.pages.count && ![h matches:@""].count);
    [h recordURL:[NSURL URLWithString:@"https://example.com/guide?view=dark#start"] title:@"Guide"];
    [h recordURL:[NSURL URLWithString:@"http://proxy.localhost:3000/path"] title:@"Local"];
    assert([h matches:@""].count == 2);
    assert([[[h matches:@"local"] firstObject][@"url"] isEqual:@"http://localhost:3000/path"]);
    [h recordURL:[NSURL URLWithString:@"https://example.com/home"] title:@"hello\nworld"];
    assert([[[h matches:@"home"] firstObject][@"title"] isEqual:@"example.com"]);
    NSString *key = pages.pages.allKeys.firstObject;
    pages.pages[key] = @[NSNull.null, @{}, @{@"url":@"https://example.com/?code=private", @"title":@"secret"},
        @{@"url":@"javascript:foo", @"title":@"bad"}, @{@"url":@23, @"title":@"bad"}];
    assert(![h matches:@""].count);
    [h recordURL:[NSURL URLWithString:@"https://example.com/public"] title:@"Recovered"];
    assert([h matches:@""].count == 1);
}

static void checkOrder(void) {
    TestPages *pages = [TestPages new];
    CodevisorBrowserHistory *h = history(pages, profile(@"c"));
    for (NSUInteger i = 0; i < 203; i++) {
        NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"https://guide.example.com/page/%lu", (unsigned long)i]];
        [h recordURL:url title:[NSString stringWithFormat:@"Page %lu", (unsigned long)i]];
    }
    assert([pages.pages.allValues.firstObject count] == 200);
    assert(![h matches:@"page/0"].count);
    assert([h matches:@""].count == 3);
    [h recordURL:[NSURL URLWithString:@"https://www.aurora.example.com/"] title:@"Garden"];
    [h recordURL:[NSURL URLWithString:@"https://example.com/aurora/"] title:@"Layout"];
    [h recordURL:[NSURL URLWithString:@"https://example.com/docs"] title:@"Aurora Guide"];
    [h recordURL:[NSURL URLWithString:@"https://example.com/fern"] title:@"Aurora News"];
    NSArray *items = [h matches:@"  AURORA "];
    assert(items.count == 3);
    assert([items[0][@"title"] isEqual:@"Garden"] && [items[0][@"completion"] boolValue]);
    assert([items[1][@"title"] isEqual:@"Aurora News"] && ![items[1][@"completion"] boolValue]);
    assert([items[2][@"title"] isEqual:@"Aurora Guide"]);
    assert([[[h matches:@""] firstObject][@"title"] isEqual:@"Aurora News"]);
}

static void checkControls(void) {
    TestPages *pages = [TestPages new];
    CodevisorBrowserHistory *h = history(pages, profile(@"a"));
    [h recordURL:[NSURL URLWithString:@"https://one.example.com/"] title:@"First"];
    [h recordURL:[NSURL URLWithString:@"https://two.example.com/"] title:@"Second"];
    [h recordURL:[NSURL URLWithString:@"https://three.example.com/"] title:@"Third"];
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,500,380) styleMask:NSWindowStyleMaskTitled
        backing:NSBackingStoreBuffered defer:YES];
    window.releasedWhenClosed = NO;
    NSTextField *field = [NSTextField textFieldWithString:@""];
    field.target = pages;
    field.action = @selector(go:);
    field.frame = NSMakeRect(100,340,280,24);
    [window.contentView addSubview:field];
    CodevisorAddressSuggestions *list = [[CodevisorAddressSuggestions alloc] initWithHistory:h field:field];
    [window.contentView addSubview:list];
    [list show:@""];
    assert(!list.hidden && !pages.requests);
    assert(NSContainsRect(window.contentView.bounds, list.frame));
    assert(![list handle:@selector(insertNewline:)]);
    assert([list handle:@selector(moveUp:)]);
    assert([list handle:@selector(insertNewline:)]);
    assert([pages.selected isEqual:@"https://one.example.com/"] && pages.requests == 1);
    assert(list.hidden && ![list handle:@selector(moveDown:)]);
    [list show:@"EXAMPLE"];
    assert([list handle:@selector(moveDown:)]);
    assert([list handle:@selector(moveDown:)]);
    assert([list handle:@selector(insertTab:)]);
    assert([pages.selected isEqual:@"https://two.example.com/"] && pages.requests == 2);
    [list show:@"three."];
    assert([list handle:@selector(insertNewline:)]);
    assert([pages.selected isEqual:@"https://three.example.com/"] && pages.requests == 3);
    [list show:@"one"];
    assert([list handle:@selector(cancelOperation:)] && list.hidden);
    assert(![list handle:@selector(insertNewline:)]);
    [list show:@"missing"];
    assert(list.hidden);
    [list show:@"two"];
    NSButton *row = (NSButton *)list.subviews.lastObject;
    assert([row.accessibilityLabel containsString:@"Second"]);
    assert([row.title containsString:@"https://two.example.com/"] && [row.title containsString:@"Second"]);
    [row performClick:nil];
    assert([pages.selected isEqual:@"https://two.example.com/"] && pages.requests == 4);
    [list show:@"one"];
    [h clear];
    assert([list handle:@selector(insertNewline:)]);
    assert(pages.requests == 4 && list.hidden);
    [h recordURL:[NSURL URLWithString:@"https://one.example.com/"] title:@"Again"];
    field.enabled = NO;
    [list show:@"one"];
    assert(list.hidden);
    field.enabled = YES;
    field.frame = NSMakeRect(4,30,140,24);
    [list show:@"one"];
    assert(list.hidden && pages.requests == 4);
    [window close];
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        checkIsolation();
        checkPrivacy();
        checkOrder();
        checkControls();
        puts("Local browser history passed");
    }
    return 0;
}
