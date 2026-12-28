#import <Foundation/Foundation.h>
#include <libxml/HTMLparser.h>
#include <stdint.h>

static const NSUInteger inputLimit = 128 * 1024;
static const NSUInteger outputLimit = 768 * 1024;
static const NSUInteger depthLimit = 64;
static const NSUInteger nodeLimit = 8192;
static const NSUInteger attributeLimit = 64;

static BOOL matches(NSString *value, NSString *pattern) {
    return value.length && [value rangeOfString:pattern options:NSRegularExpressionSearch].location != NSNotFound;
}

static NSString *trim(NSString *value) {
    return [value stringByTrimmingCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@" \t\r\n\f"]];
}

static NSString *escape(NSString *value) {
    value = [value stringByReplacingOccurrencesOfString:@"&" withString:@"&amp;"];
    value = [value stringByReplacingOccurrencesOfString:@"<" withString:@"&lt;"];
    value = [value stringByReplacingOccurrencesOfString:@">" withString:@"&gt;"];
    value = [value stringByReplacingOccurrencesOfString:@"\"" withString:@"&quot;"];
    return [value stringByReplacingOccurrencesOfString:@"'" withString:@"&#39;"];
}

static NSString *string(const xmlChar *value) {
    return value ? [NSString stringWithUTF8String:(const char *)value] : nil;
}

static NSString *take(xmlChar *value) {
    NSString *text = string(value);
    xmlFree(value);
    return text;
}

static NSString *attribute(xmlNode *element, NSString *name) {
    return take(xmlGetProp(element, (const xmlChar *)name.UTF8String));
}

static BOOL validate(xmlNode *node, NSUInteger depth, NSUInteger *count) {
    for (; node; node = node->next) {
        if (depth > depthLimit || ++*count > nodeLimit || node->type == XML_PI_NODE) return NO;
        if (node->type != XML_ELEMENT_NODE) continue;
        NSUInteger attributes = 0;
        for (xmlAttr *attr = node->properties; attr; attr = attr->next) {
            if (++attributes > attributeLimit) return NO;
        }
        if (!validate(node->children, depth + 1, count)) return NO;
    }
    return YES;
}

static xmlDoc *parseHTML(const uint8_t *input, NSUInteger length) {
    NSString *source = [[NSString alloc] initWithBytes:input length:length encoding:NSUTF8StringEncoding];
    if (!source.length) return NULL;
    if (matches(source, @"\\x00|<\\?|<!(?!--|(?i:doctype[ \\t\\r\\n\\f]+html[ \\t\\r\\n\\f]*>))|"
                        "(?i:<\\s*(?:[^\\s<>/:]+:)?include(?=[\\s/>])|www\\.w3\\.org/2001/xinclude)")) return NULL;

    int options = HTML_PARSE_NONET | HTML_PARSE_NODEFDTD | HTML_PARSE_NOERROR |
        HTML_PARSE_NOWARNING | HTML_PARSE_IGNORE_ENC;
    return htmlReadMemory((const char *)input, (int)length, NULL, "UTF-8", options);
}

static NSString *declarations(NSString *source) {
    if (!source.length || matches(source, @"[\\\\<>@&{}]|/\\*")) return @"";

    NSMutableArray<NSString *> *kept = [NSMutableArray array];
    for (NSString *entry in [source componentsSeparatedByString:@";"]) {
        NSArray<NSString *> *pair = [entry componentsSeparatedByString:@":"];
        if (pair.count != 2) continue;
        NSString *property = trim(pair.firstObject).lowercaseString;
        NSString *value = trim(pair.lastObject);
        if (!matches(property, @"\\A(?:color|background(?:-color)?|font(?:-family|-size|-style|-weight)?|"
                                "text-(?:align|decoration|indent|transform|shadow)|line-height|letter-spacing|"
                                "white-space|word-break|word-spacing|overflow-wrap|vertical-align|display|"
                                "(?:margin|padding)(?:-top|-right|-bottom|-left)?|(?:min-|max-)?(?:width|height)|"
                                "border(?:-collapse|-spacing|-radius|(?:-top|-right|-bottom|-left)?(?:-color|-width|-style)?)|"
                                "list-style-type|table-layout|caption-side|box-sizing|opacity)\\z")) continue;
        if (!matches(value, @"\\A(?:[a-zA-Z0-9_#.,%+! \\t\\r\\n'-]+|(?:rgba?|hsla?)\\([0-9.,% /+-]+\\))\\z")) continue;
        [kept addObject:[NSString stringWithFormat:@"%@: %@", property, value]];
    }
    return [kept componentsJoinedByString:@"; "];
}

static BOOL validMedia(NSString *media) {
    NSString *query = @"\\A(?:(?:only|not)\\s+)?(?:screen|print|all|\\([a-zA-Z0-9 ._:/%<>=-]+\\))"
                       "(?:\\s+and\\s+\\([a-zA-Z0-9 ._:/%<>=-]+\\))*\\z";
    for (NSString *part in [media.lowercaseString componentsSeparatedByString:@","]) {
        if (!matches(trim(part), query)) return NO;
    }
    return YES;
}

static void appendStyle(xmlNode *element, NSMutableString *html) {
    NSString *type = trim(attribute(element, @"type")).lowercaseString;
    if (type.length && ![type isEqualToString:@"text/css"]) return;
    NSString *media = trim(attribute(element, @"media"));
    if (media.length && !validMedia(media)) return;

    NSString *source = take(xmlNodeGetContent(element));
    if (!source.length || matches(source, @"[\\\\<@&]|/\\*")) return;
    NSMutableString *sheet = [NSMutableString string];
    NSArray<NSString *> *rules = [source componentsSeparatedByString:@"}"];
    for (NSUInteger i = 0; i + 1 < rules.count; i++) {
        NSArray<NSString *> *parts = [rules[i] componentsSeparatedByString:@"{"];
        if (parts.count != 2) return;
        NSString *selector = trim(parts.firstObject);
        if (!matches(selector, @"\\A[a-zA-Z0-9_#.,:*+>~ \\t\\r\\n-]+\\z")) continue;
        NSString *body = declarations(parts.lastObject);
        if (body.length) [sheet appendFormat:@"%@ { %@ }\n", selector, body];
    }
    if (!sheet.length) return;
    [html appendString:@"<style"];
    if (media.length) [html appendFormat:@" media=\"%@\"", escape(media)];
    [html appendFormat:@">%@</style>", sheet];
}

static void appendAttributes(xmlNode *element, NSString *tag, NSMutableString *html) {
    for (xmlAttr *attr = element->properties; attr; attr = attr->next) {
        NSString *name = string(attr->name).lowercaseString;
        NSString *value = take(xmlNodeListGetString(element->doc, attr->children, 1)) ?: @"";
        if ([name isEqualToString:@"style"]) {
            value = declarations(value);
            if (!value.length) continue;
        } else if ([name isEqualToString:@"href"] && [tag isEqualToString:@"a"]) {
            if (attribute(element, @"download") || attribute(element, @"ping")) continue;
            if (!matches(value, @"\\A#[\\p{L}\\p{M}\\p{N}_.:-]+\\z")) continue;
        } else if ([name isEqualToString:@"open"] && [tag isEqualToString:@"details"]) {
            [html appendString:@" open"];
            continue;
        } else if ([name isEqualToString:@"start"] && [tag isEqualToString:@"ol"]) {
            if (!matches(value, @"\\A-?[0-9]{1,9}\\z")) continue;
        } else if (([tag isEqualToString:@"td"] || [tag isEqualToString:@"th"]) &&
                   ([name isEqualToString:@"colspan"] || [name isEqualToString:@"rowspan"])) {
            if (!matches(value, @"\\A[0-9]{1,3}\\z")) continue;
        } else if (!matches(name, @"\\A(?:class|id|title|lang|dir|role|aria-label|aria-hidden)\\z")) {
            continue;
        }
        [html appendFormat:@" %@=\"%@\"", name, escape(value)];
    }
}

static void appendNode(xmlNode *node, NSSet<NSString *> *tags, NSMutableString *html) {
    if (node->type == XML_TEXT_NODE || node->type == XML_CDATA_SECTION_NODE) {
        [html appendString:escape(string(node->content) ?: @"")];
        return;
    }
    if (node->type != XML_ELEMENT_NODE || xmlHasProp(node, BAD_CAST "hidden")) return;

    NSString *tag = string(node->name).lowercaseString;
    if ([tag isEqualToString:@"style"]) {
        appendStyle(node, html);
        return;
    }
    if (![tags containsObject:tag]) return;

    [html appendFormat:@"<%@", tag];
    appendAttributes(node, tag, html);
    [html appendString:@">"];
    if ([tag isEqualToString:@"br"] || [tag isEqualToString:@"hr"] ||
        [tag isEqualToString:@"wbr"] || [tag isEqualToString:@"col"]) return;

    for (xmlNode *child = node->children; child; child = child->next) appendNode(child, tags, html);
    [html appendFormat:@"</%@>", tag];
}

static NSString *render(xmlNode *root) {
    NSString *names = @"html head body a abbr address article aside b bdi bdo blockquote br caption center cite code "
                       "col colgroup data dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 "
                       "header hgroup hr i ins kbd li main mark menu nav ol p pre q rp rt ruby s samp section small "
                       "span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr";
    NSSet *tags = [NSSet setWithArray:[names componentsSeparatedByString:@" "]];
    NSMutableString *html = [NSMutableString stringWithString:
        @"<!doctype html><meta charset=\"utf-8\">"
         "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; "
         "base-uri 'none'; form-action 'none'\">"
         "<meta name=\"referrer\" content=\"no-referrer\">"
         "<meta http-equiv=\"x-dns-prefetch-control\" content=\"off\">"];
    appendNode(root, tags, html);
    return html;
}

uint64_t codevisor_prepare_html(const uint8_t *input, uint64_t length, uint8_t *out, uint64_t capacity) {
    if (!input || !length || length > inputLimit || !out || !capacity) return 0;
    @try {
        @autoreleasepool {
            xmlDoc *document = parseHTML(input, (NSUInteger)length);
            if (!document) return 0;
            NSString *html;
            @try {
                xmlNode *root = xmlDocGetRootElement(document);
                NSUInteger count = 0;
                if (!root || !validate(root, 0, &count)) return 0;
                html = render(root);
            } @finally {
                xmlFreeDoc(document);
            }
            NSData *data = [html dataUsingEncoding:NSUTF8StringEncoding];
            if (!data.length || data.length > outputLimit || data.length > capacity) return 0;
            [data getBytes:out length:data.length];
            return data.length;
        }
    } @catch (...) {
        return 0;
    }
}
