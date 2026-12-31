// The colors and fonts that the kit's palette and text styles are held against.
#import <AppKit/AppKit.h>

uint64_t appkit_colors(bool dark, double *out, uint64_t cap) {
    @autoreleasepool {
        __block uint64_t n = 0;
        NSAppearance *look = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
        [look performAsCurrentDrawingAppearance:^{
            NSArray<NSColor *> *colors = @[
                NSColor.labelColor, NSColor.secondaryLabelColor, NSColor.tertiaryLabelColor, NSColor.quaternaryLabelColor,
                NSColor.placeholderTextColor, NSColor.disabledControlTextColor, NSColor.linkColor,
                NSColor.textBackgroundColor, NSColor.windowBackgroundColor, NSColor.underPageBackgroundColor,
                NSColor.separatorColor, NSColor.tertiarySystemFillColor, NSColor.systemFillColor,
                NSColor.quaternarySystemFillColor, NSColor.controlColor, NSColor.controlAccentColor,
                NSColor.alternateSelectedControlTextColor, NSColor.selectedContentBackgroundColor,
                NSColor.unemphasizedSelectedContentBackgroundColor, NSColor.selectedTextBackgroundColor,
                NSColor.unemphasizedSelectedTextBackgroundColor, NSColor.keyboardFocusIndicatorColor,
                NSColor.findHighlightColor, NSColor.systemRedColor, NSColor.systemOrangeColor,
                NSColor.systemYellowColor, NSColor.systemGreenColor, NSColor.systemBlueColor,
            ];
            if (colors.count * 4 > cap) return;
            for (NSColor *color in colors) {
                NSColor *c = [color colorUsingColorSpace:NSColorSpace.extendedSRGBColorSpace];
                if (!c) { n = 0; return; }
                out[n++] = c.redComponent;
                out[n++] = c.greenComponent;
                out[n++] = c.blueComponent;
                out[n++] = c.alphaComponent;
            }
        }];
        return n;
    }
}

uint64_t appkit_fonts(double *out, uint64_t cap) {
    @autoreleasepool {
        NSArray<NSFontTextStyle> *styles = @[
            NSFontTextStyleLargeTitle, NSFontTextStyleTitle1, NSFontTextStyleTitle2, NSFontTextStyleTitle3,
            NSFontTextStyleHeadline, NSFontTextStyleBody, NSFontTextStyleCallout, NSFontTextStyleSubheadline,
            NSFontTextStyleCaption1, NSFontTextStyleCaption2,
        ];
        if (styles.count * 2 > cap) return 0;
        NSLayoutManager *layout = [NSLayoutManager new];
        uint64_t n = 0;
        for (NSFontTextStyle style in styles) {
            double size = [NSFont preferredFontForTextStyle:style options:@{}].pointSize;
            out[n++] = size;
            out[n++] = [layout defaultLineHeightForFont:[NSFont systemFontOfSize:size]];
        }
        return n;
    }
}
