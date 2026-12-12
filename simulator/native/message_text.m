#import <AppKit/AppKit.h>

double rauna_message_text(uint32_t *pixels, size_t size, const uint8_t *text, size_t length,
                          double x, double y, double width, double height, double offset,
                          double font_size, uint32_t color, bool centered, bool wrap) {
    @autoreleasepool {
        NSString *string = [[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding];
        if (string.length == 0) return 0;
        NSMutableParagraphStyle *paragraph = [[NSMutableParagraphStyle alloc] init];
        paragraph.alignment = centered ? NSTextAlignmentCenter : NSTextAlignmentLeft;
        paragraph.lineBreakMode = wrap ? NSLineBreakByWordWrapping : NSLineBreakByTruncatingTail;
        paragraph.lineSpacing = 4;
        NSColor *ink = [NSColor colorWithSRGBRed:((color >> 16) & 255) / 255.0
                                         green:((color >> 8) & 255) / 255.0
                                          blue:(color & 255) / 255.0 alpha:1];
        NSAttributedString *label = [[NSAttributedString alloc] initWithString:string attributes:@{
            NSFontAttributeName: [NSFont systemFontOfSize:font_size],
            NSForegroundColorAttributeName: ink,
            NSParagraphStyleAttributeName: paragraph
        }];
        NSStringDrawingOptions options = NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading;
        CGFloat contentHeight = height;
        if (wrap) {
            contentHeight = ceil([label boundingRectWithSize:NSMakeSize(width, CGFLOAT_MAX)
                                                    options:options context:nil].size.height) + 2;
        } else {
            options |= NSStringDrawingTruncatesLastVisibleLine;
        }
        offset = fmax(0, fmin(offset, contentHeight - height));

        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef bitmap = CGBitmapContextCreate(pixels, size, size, 8, size * 4, space,
                                                    kCGBitmapByteOrder32Little | kCGImageAlphaNoneSkipFirst);
        CGColorSpaceRelease(space);
        if (!bitmap) return 0;

        CGContextTranslateCTM(bitmap, 0, size);
        CGContextScaleCTM(bitmap, 1, -1);
        CGContextClipToRect(bitmap, CGRectMake(x, y, width, height));
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithCGContext:bitmap flipped:YES]];
        [label drawWithRect:NSMakeRect(x, y - offset, width, contentHeight) options:options context:nil];
        [NSGraphicsContext restoreGraphicsState];
        CGContextRelease(bitmap);
        return fmax(0, contentHeight - height);
    }
}
