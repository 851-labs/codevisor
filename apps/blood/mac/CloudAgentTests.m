#import "CloudAccountFixture.h"

static NSString *const Client = @"agent/a ?#%+";
static NSString *const Connected = @"2026-01-01T00:00:00.000Z";
static NSString *const MCP = @"https://cloud.codevisor.dev/mcp";

static NSDictionary *Actor(void) {
    return @{@"userId": @"person-1"};
}

static NSDictionary *Agent(void) {
    return @{@"clientId": Client, @"name": @"Sample", @"connectedAt": Connected};
}

static NSDictionary *Selection(void) {
    return @{@"userId": @"person-1", @"clientId": Client, @"name": @"Sample", @"connectedAt": Connected};
}

static NSDictionary *Fields(NSString *operation) {
    if ([operation isEqual:@"connectedAgents"]) return Actor();
    return Selection();
}

static NSDictionary *Changing(NSDictionary *original, NSDictionary *changes) {
    NSMutableDictionary *result = [original mutableCopy];
    [result addEntriesFromDictionary:changes];
    return result;
}

static Exchange *Listing(id apps) {
    return Expect(@"connectedAgents", nil, HeaderToken, 200, @{@"apps": apps});
}

static Exchange *Disconnect(NSInteger status) {
    return Expect(@"disconnectAgent", @{@"clientId": Client}, HeaderToken, status, nil);
}

static void CheckListing(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *first = Changing(Agent(), @{@"uri": @"https://private-app.invalid", @"token": BodyToken});
    NSDictionary *second = @{@"clientId": @"other", @"name": @"Sample"};
    NSDictionary *third = @{@"clientId": @"third", @"name": @"Example"};
    Exchange *list = Listing(@[first, Changing(second, @{@"connectedAt": NSNull.null}), third]);
    list.json = Changing(list.json, @{@"mcpUrl": MCP, @"accessToken": HeaderToken, @"userId": @"private-user"});
    list.header = BodyToken;
    Check(identity, @"connectedAgents", Actor(), @[Session(HeaderToken), list],
          @{@"userId": @"person-1", @"apps": @[Agent(), second, third], @"mcpUrl": MCP});
    Check(identity, @"connectedAgents", Actor(), @[Session(HeaderToken), Listing(@[])],
          @{@"userId": @"person-1", @"apps": @[]});
    assert(!identity.saves && !identity.clears);
}

static void CheckRejectedFields(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *failed = @{@"ok": @NO};
    for (NSString *operation in @[@"connectedAgents", @"disconnectAgent"]) {
        NSDictionary *fields = Fields(operation);
        Check([TestIdentity new], operation, fields, @[], failed);
        Check(identity, operation, Changing(fields, @{@"userId": @"person-2"}), @[], failed);
        Check(identity, operation, Changing(fields, @{@"token": BodyToken}), @[], failed);
        for (NSString *key in fields) {
            NSMutableDictionary *missing = [fields mutableCopy];
            [missing removeObjectForKey:key];
            Check(identity, operation, missing, @[], failed);
        }
    }
    for (NSDictionary *change in @[@{@"connectedAt": NSNull.null}, @{@"name": @""}, @{@"name": @"a\nb"},
                                   @{@"name": @123}, @{@"clientId": @[]}, @{@"connectedAt": @12}]) {
        Check(identity, @"disconnectAgent", Changing(Selection(), change), @[], failed);
    }
}

static void CheckUnsafeListings(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *failed = @{@"ok": @NO};
    for (id apps in @[NSNull.null, @{}, @[@42], @[@{}], @[Agent(), Changing(Agent(), @{@"name": @"Second"})]]) {
        Check(identity, @"connectedAgents", Actor(), @[Session(HeaderToken), Listing(apps)], failed);
    }
    for (id url in @[@42, @"https://other.invalid/mcp", @"https://cloud.codevisor.dev/mcp?token=private-test",
                     @"https://private-user@cloud.codevisor.dev/mcp"]) {
        Exchange *list = Listing(@[Agent()]);
        list.json = Changing(list.json, @{@"mcpUrl": url});
        Check(identity, @"connectedAgents", Actor(), @[Session(HeaderToken), list], failed);
    }
    for (NSDictionary *change in @[@{@"name": @" "}, @{@"name": HeaderToken}, @{@"clientId": NSNull.null},
                                   @{@"connectedAt": @42}, @{@"connectedAt": @""}]) {
        Check(identity, @"connectedAgents", Actor(), @[Session(HeaderToken), Listing(@[Changing(Agent(), change)])],
              failed);
    }
    for (NSString *bad in @[@"", @" ", @" x", @"x\n", @".", @"..", @"a/../b", @"x\\y", @"x\u202Ey"]) {
        NSDictionary *change = @{@"clientId": bad};
        Check(identity, @"disconnectAgent", Changing(Selection(), change), @[], failed);
        Check(identity, @"connectedAgents", Actor(), @[Session(HeaderToken), Listing(@[Changing(Agent(), change)])],
              failed);
    }
}

static void CheckFreshSelection(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *failed = @{@"ok": @NO};
    NSDictionary *other = Changing(Agent(), @{@"clientId": @"other"});
    NSDictionary *undated = @{@"clientId": Client, @"name": @"Sample"};
    NSDictionary *selection = Changing(Selection(), @{@"connectedAt": @""});
    NSDictionary *done = @{@"ok": @YES, @"userId": @"person-1"};
    Check(identity, @"disconnectAgent", selection, @[Session(HeaderToken), Listing(@[undated]), Disconnect(204)], done);
    Check(identity, @"disconnectAgent", selection, @[Session(HeaderToken), Listing(@[Agent()])], failed);
    for (NSArray *apps in @[@[], @[other], @[Agent(), Agent()], @[Agent(), @{}], @[undated],
                            @[Changing(Agent(), @{@"name": @"Renamed"})],
                            @[Changing(Agent(), @{@"connectedAt": @"2026-02-02T00:00:00.000Z"})]]) {
        Check(identity, @"disconnectAgent", Selection(), @[Session(HeaderToken), Listing(apps)], failed);
    }
    Exchange *denied = Listing(@[Agent()]);
    denied.status = 401;
    Check(identity, @"disconnectAgent", Selection(), @[Session(HeaderToken), denied], failed);
    for (NSNumber *status in @[@0, @200, @202, @401, @404, @500, @204]) {
        Exchange *deletion = Disconnect(status.integerValue);
        if (deletion.status == 204 || deletion.status == 200) deletion.json = @{@"ok": @YES};
        NSArray *steps = @[Session(HeaderToken), Listing(@[Agent()]), deletion];
        Check(identity, @"disconnectAgent", Selection(), steps, failed);
    }
    assert(!identity.saves && !identity.clears);
}

static void CheckIdentity(void) {
    for (NSString *operation in @[@"connectedAgents", @"disconnectAgent"]) {
        NSDictionary *fields = Fields(operation);
        Exchange *wrong = Expect(@"session", nil, HeaderToken, 200, @{@"user": @{@"id": @"person-2"}});
        Exchange *expired = Expect(@"session", nil, HeaderToken, 401, nil);
        TestIdentity *identity = SignedIn();
        for (Exchange *session in @[wrong, expired]) {
            Check(identity, operation, fields, @[session], @{@"ok": @NO});
        }
        assert(!identity.saves && !identity.clears);
        CheckReplaced(SignedIn(), operation, fields, @[Session(HeaderToken)], OtherAccount());
        CheckReplaced(SignedIn(), operation, fields, @[Session(HeaderToken), Listing(@[Agent()])], Record(BodyToken));
    }
    CheckReplaced(SignedIn(), @"disconnectAgent", Selection(),
                  @[Session(HeaderToken), Listing(@[Agent()]), Disconnect(204)], OtherAccount());
}

@interface BloodCloudRequests (AgentFixture)
- (instancetype)initWithSessionFactory:(NSURLSession *(^)(NSURLSessionConfiguration *,
                                                          id<NSURLSessionDataDelegate>))factory;
@end

@interface AgentSession : NSObject
@property(nonatomic, strong) id<NSURLSessionDataDelegate> delegate;
@property(nonatomic, copy) NSURLRequest *request;
@property(nonatomic, copy) NSString *url;
@property(nonatomic, copy) NSString *method;
@property(nonatomic, strong) NSDictionary *response;
@end

@implementation AgentSession

- (NSURLSessionDataTask *)dataTaskWithRequest:(NSURLRequest *)request {
    self.request = request;
    return (id)self;
}

- (void)resume {
    assert([self.request.HTTPMethod isEqual:self.method]);
    assert([self.request.URL.absoluteString isEqual:self.url]);
    assert(!self.request.HTTPBody && ![self.request valueForHTTPHeaderField:@"Content-Type"]);
    assert([[self.request valueForHTTPHeaderField:@"Authorization"] isEqual:@"Bearer private-header-token"]);
    assert(!self.request.HTTPShouldHandleCookies);
    NSHTTPURLResponse *http = [[NSHTTPURLResponse alloc] initWithURL:self.request.URL
        statusCode:self.response ? 200 : 204 HTTPVersion:@"HTTP/1.1" headerFields:@{@"Set-Auth-Token": BodyToken}];
    [self.delegate URLSession:(id)self dataTask:(id)self didReceiveResponse:http
        completionHandler:^(NSURLSessionResponseDisposition decision) {
            assert(decision == NSURLSessionResponseAllow);
        }];
    if (self.response) {
        NSData *data = [NSJSONSerialization dataWithJSONObject:self.response options:0 error:NULL];
        [self.delegate URLSession:(id)self dataTask:(id)self didReceiveData:data];
    }
    [self.delegate URLSession:(id)self task:(id)self didCompleteWithError:nil];
}

- (void)finishTasksAndInvalidate {
    [self.delegate URLSession:(id)self didBecomeInvalidWithError:nil];
}

@end

static AgentSession *Route(NSString *method, NSString *url, NSDictionary *response) {
    AgentSession *session = [AgentSession new];
    session.method = method;
    session.url = url;
    session.response = response;
    return session;
}

static void CheckRoute(NSString *clientId, NSString *url) {
    NSDictionary *change = @{@"clientId": clientId};
    NSDictionary *other = Changing(Agent(), @{@"clientId": @"agent/a%20?#%+"});
    NSDictionary *listing = @{@"apps": @[other, Changing(Agent(), change)]};
    NSArray<AgentSession *> *routes = @[
        Route(@"GET", @"https://api.codevisor.dev/api/auth/get-session", @{@"user": @{@"id": @"person-1"}}),
        Route(@"GET", @"https://api.codevisor.dev/api/connected-agents", listing),
        Route(@"DELETE", url, nil)
    ];
    __block NSUInteger index = 0;
    BloodCloudRequests *requests = [[BloodCloudRequests alloc] initWithSessionFactory:
        ^NSURLSession *(NSURLSessionConfiguration *configuration, id<NSURLSessionDataDelegate> delegate) {
            assert(!configuration.URLCache && !configuration.URLCredentialStorage);
            assert(index < routes.count);
            AgentSession *session = routes[index++];
            session.delegate = delegate;
            return (id)session;
        }];
    TestIdentity *identity = SignedIn();
    BloodCloudAccount *account = [[BloodCloudAccount alloc] initWithIdentity:(BloodCloudIdentity *)identity
                                                                    requests:requests];
    NSDictionary *result = [account perform:@"disconnectAgent" fields:Changing(Selection(), change)];
    assert(index == routes.count);
    assert(([result isEqual:@{@"ok": @YES, @"userId": @"person-1"}]));
    assert(!identity.saves && !identity.clears);
}

int main(void) {
    @autoreleasepool {
        CheckListing();
        CheckRejectedFields();
        CheckUnsafeListings();
        CheckFreshSelection();
        CheckIdentity();
        CheckRoute(Client, @"https://api.codevisor.dev/api/connected-agents/agent%2Fa%20%3F%23%25%2B");
        CheckRoute(@"a/b", @"https://api.codevisor.dev/api/connected-agents/a%2Fb");
        CheckRoute(@"a%2Fb", @"https://api.codevisor.dev/api/connected-agents/a%252Fb");
        CheckRoute(@"é/一", @"https://api.codevisor.dev/api/connected-agents/%C3%A9%2F%E4%B8%80");
    }
    return 0;
}
