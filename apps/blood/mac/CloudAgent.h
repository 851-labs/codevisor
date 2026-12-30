#import <Foundation/Foundation.h>

static inline BOOL BloodAgentID(id value) {
    if (![value isKindOfClass:NSString.class] || ![value length] || [value length] > 512) return NO;
    NSString *clientId = value;
    if ([clientId rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
        [clientId rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound ||
        [clientId containsString:@"\\"] || ![clientId canBeConvertedToEncoding:NSUTF8StringEncoding]) return NO;
    if (![clientId isEqual:[clientId stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet]])
        return NO;
    for (NSString *part in [clientId componentsSeparatedByString:@"/"]) {
        if ([part isEqual:@"."] || [part isEqual:@".."]) return NO;
    }
    return YES;
}
