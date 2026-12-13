#import <AppKit/AppKit.h>

static NSAttributedString *message_text(const uint8_t *text, size_t length, double font_size,
                                        uint32_t color, bool centered, bool wrap) {
    NSString *string = [[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding];
    if (string.length == 0) return nil;
    NSMutableParagraphStyle *paragraph = [[NSMutableParagraphStyle alloc] init];
    paragraph.alignment = centered ? NSTextAlignmentCenter : NSTextAlignmentLeft;
    paragraph.lineBreakMode = wrap ? NSLineBreakByWordWrapping : NSLineBreakByTruncatingTail;
    paragraph.lineSpacing = 4;
    NSColor *ink = [NSColor colorWithSRGBRed:((color >> 16) & 255) / 255.0
                                     green:((color >> 8) & 255) / 255.0
                                      blue:(color & 255) / 255.0 alpha:1];
    return [[NSAttributedString alloc] initWithString:string attributes:@{
        NSFontAttributeName: [NSFont systemFontOfSize:font_size],
        NSForegroundColorAttributeName: ink,
        NSParagraphStyleAttributeName: paragraph
    }];
}

static const NSStringDrawingOptions line_options =
    NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading;

void rauna_measure_message(const uint8_t *text, size_t length, double max_width,
                           size_t *width, size_t *height) {
    @autoreleasepool {
        NSAttributedString *label = message_text(text, length, 19, 0, false, true);
        if (!label) {
            *width = *height = 0;
            return;
        }
        NSSize size = [label boundingRectWithSize:NSMakeSize(max_width, CGFLOAT_MAX)
                                         options:line_options context:nil].size;
        *width = (size_t)ceil(size.width);
        *height = (size_t)ceil(size.height);
    }
}

void rauna_message_text(uint32_t *pixels, size_t size, const uint8_t *text, size_t length,
                        double x, double y, double width, double height, double clip_top,
                        double clip_bottom, double font_size, uint32_t color, bool centered, bool wrap) {
    @autoreleasepool {
        NSAttributedString *label = message_text(text, length, font_size, color, centered, wrap);
        if (!label) return;
        const CGRect clip = CGRectIntersection(CGRectMake(x, y, width, height),
                                                CGRectMake(x, clip_top, width, clip_bottom - clip_top));
        if (CGRectIsEmpty(clip)) return;

        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef bitmap = CGBitmapContextCreate(pixels, size, size, 8, size * 4, space,
                                                    kCGBitmapByteOrder32Little | kCGImageAlphaNoneSkipFirst);
        CGColorSpaceRelease(space);
        if (!bitmap) return;
        CGContextTranslateCTM(bitmap, 0, size);
        CGContextScaleCTM(bitmap, 1, -1);
        CGContextClipToRect(bitmap, clip);
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithCGContext:bitmap flipped:YES]];
        NSStringDrawingOptions options = line_options | (wrap ? 0 : NSStringDrawingTruncatesLastVisibleLine);
        [label drawWithRect:NSMakeRect(x, y, width, height) options:options context:nil];
        [NSGraphicsContext restoreGraphicsState];
        CGContextRelease(bitmap);
    }
}
