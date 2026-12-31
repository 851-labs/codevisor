#import "CloudAccountFixture.h"

static NSDictionary *Device(void) {
    return @{@"deviceId": @"device-main", @"name": @"Desk", @"os": @"macOS",
             @"online": @YES, @"lastSeenAt": @"2026-01-01T00:00:00.000Z",
             @"serverId": @"server-main", @"icon": @"macstudio", @"appVersion": @"1.0"};
}

static Exchange *Roster(id devices) {
    return Expect(@"machines", nil, HeaderToken, 200, @{@"machines": devices});
}

static NSDictionary *Payload(NSDictionary *changes) {
    return @{@"userId": @"person-1", @"deviceId": @"device-main", @"changes": changes};
}

static Exchange *Update(NSDictionary *changes) {
    return Expect(@"updateMachine", @{@"deviceId": @"device-main", @"changes": changes},
                  HeaderToken, 200, @{@"ok": @YES, @"serverHint": @"private-hint"});
}

static void CheckMachines(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *invalid = @{@"ok": @NO};
    Check([TestIdentity new], @"machines", @{}, @[], @{@"userId": NSNull.null, @"machines": @[]});
    Check(identity, @"machines", @{@"token": HeaderToken}, @[], invalid);
    NSMutableDictionary *mac = [Device() mutableCopy];
    mac[@"publicKey"] = @"private-data";
    mac[@"addedBy"] = @{@"name": @"private-user"};
    mac[@"tunnel"] = @{@"endpoint": @"private-address"};
    NSDictionary *temporary = @{@"name": @"private-vm", @"ephemeral": @{@"provider": @"test"}};
    Check(identity, @"machines", @{}, @[Roster(@[mac, temporary])],
          @{@"userId": @"person-1", @"machines": @[Device()]});
    for (id devices in @[@[Device(), mac], @{}, NSNull.null, @[@123], @[@{}]]) {
        Check(identity, @"machines", @{}, @[Roster(devices)], invalid);
    }
    for (NSDictionary *invalidField in @[@{@"online": @1}, @{@"appVersion": @[]}, @{@"deviceId": @".."},
                                        @{@"lastSeenAt": NSNull.null}, @{@"name": @""}, @{@"os": @23}]) {
        NSMutableDictionary *bad = [mac mutableCopy];
        [bad addEntriesFromDictionary:invalidField];
        Check(identity, @"machines", @{}, @[Roster(@[bad])], invalid);
    }
    Exchange *rejected = Roster(@[mac]);
    rejected.status = 401;
    Check(identity, @"machines", @{}, @[rejected], invalid);
    CheckReplaced(identity, @"machines", @{}, @[Roster(@[mac])], OtherAccount());
}

static void CheckUpdates(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *invalid = @{@"ok": @NO};
    NSDictionary *both = @{@"name": @"Studio 前", @"icon": @"macmini"};
    NSDictionary *payload = Payload(both);
    Check([TestIdentity new], @"updateMachine", payload, @[], invalid);
    for (NSDictionary *fields in @[@{@"name": @"Desk"}, @{@"icon": @"flask"}, both]) {
        Check(identity, @"updateMachine", Payload(fields), @[Update(fields)], @{@"ok": @YES});
    }
    for (id bad in @[@{}, NSNull.null, @{@"icon": @"cloud.fill"}, @{@"name": @"New "},
                     @{@"name": @"\n"}, @{@"name": @"x\ny"}, @{@"name": NSNull.null},
                     @{@"name": @"Desk", @"token": HeaderToken}]) {
        Check(identity, @"updateMachine", Payload(bad), @[], invalid);
    }
    for (NSDictionary *changes in @[@{@"userId": @"person-2"}, @{@"deviceId": @"d/e"},
                                    @{@"deviceId": NSNull.null}, @{@"online": @YES}]) {
        NSMutableDictionary *bad = [payload mutableCopy];
        [bad addEntriesFromDictionary:changes];
        Check(identity, @"updateMachine", bad, @[], invalid);
    }
    for (id reply in @[@{@"ok": @1}, @{@"ok": @NO}, NSNull.null, @[]]) {
        Exchange *step = Update(both);
        step.json = reply;
        Check(identity, @"updateMachine", payload, @[step], invalid);
    }
    Exchange *failed = Update(both);
    failed.status = 403;
    Check(identity, @"updateMachine", payload, @[failed], invalid);
    CheckReplaced(identity, @"updateMachine", payload, @[Update(both)], OtherAccount());
}

static void CheckKeys(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *invalid = @{@"ok": @NO};
    NSMutableDictionary *device = [Device() mutableCopy];
    device[@"publicKey"] = @"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    NSDictionary *expected = @{@"userId": @"person-1", @"machines": @[device.copy]};
    device[@"tunnel"] = @{@"endpoint": @"private-address"};
    Check(identity, @"machineKeys", @{}, @[Session(HeaderToken), Roster(@[device])], expected);
    Check(identity, @"machines", @{}, @[Roster(@[device])], @{@"userId": @"person-1", @"machines": @[Device()]});
    Check([TestIdentity new], @"machineKeys", @{}, @[], @{@"userId": NSNull.null, @"machines": @[]});
    Check(identity, @"machineKeys", @{@"userId": @"person-1"}, @[], invalid);
    Check(identity, @"machineKeys", @{}, @[Expect(@"session", nil, HeaderToken, 401, @{})], invalid);
    CheckReplaced(SignedIn(), @"machineKeys", @{}, @[Session(HeaderToken), Roster(@[device])], OtherAccount());
    for (id value in @[@1, NSNull.null, @"", @"private-token"]) {
        device[@"publicKey"] = value;
        Check(identity, @"machineKeys", @{}, @[Session(HeaderToken), Roster(@[device])], invalid);
    }
}

int main(void) {
    @autoreleasepool {
        CheckMachines();
        CheckUpdates();
        CheckKeys();
    }
    return 0;
}
