#import <Foundation/Foundation.h>

BOOL CodevisorWebAddress(NSURL *url);
NSURL *CodevisorBrowserURL(NSString *address, BOOL home);
NSURL *CodevisorBrowserLink(NSString *origin, NSString *link);
NSURL *CodevisorTypedAddress(NSString *raw);
