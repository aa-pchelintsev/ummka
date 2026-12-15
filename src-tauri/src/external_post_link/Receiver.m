#import <AppKit/AppKit.h>

// Addressed only by "open -a". This test app declares no URL schemes.
@interface Receiver : NSObject <NSApplicationDelegate>
@end

@implementation Receiver
- (void)application:(NSApplication *)app openURLs:(NSArray<NSURL *> *)urls {
    NSURL *directory = NSBundle.mainBundle.bundleURL.URLByDeletingLastPathComponent;
    NSURL *receipt = [directory URLByAppendingPathComponent:@"receipt"];
    NSString *text = [[urls valueForKey:@"absoluteString"] componentsJoinedByString:@"\n"];
    if (![text writeToURL:receipt atomically:YES encoding:NSUTF8StringEncoding error:nil]) {
        exit(1);
    }
    [app terminate:nil];
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        Receiver *receiver __attribute__((objc_precise_lifetime)) = [Receiver new];
        app.delegate = receiver;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC),
                       dispatch_get_main_queue(), ^{ exit(2); });
        [app run];
    }
    return 0;
}
