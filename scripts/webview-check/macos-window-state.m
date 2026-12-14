#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

static void require(BOOL passed, NSString *message) {
    if (!passed) @throw [NSException exceptionWithName:@"WindowStateCheck" reason:message userInfo:nil];
}

static void wait_for(NSString *step, BOOL (^condition)(void)) {
    NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 10;
    do {
        if (condition()) return;
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    } while (NSProcessInfo.processInfo.systemUptime < deadline);
    require(NO, [@"Timed out waiting for " stringByAppendingString:step]);
}

static id attribute(id element, CFStringRef name) {
    CFTypeRef value = NULL;
    if (!element || AXUIElementCopyAttributeValue((__bridge AXUIElementRef)element, name, &value) != kAXErrorSuccess) {
        return nil;
    }
    return CFBridgingRelease(value);
}

static void set_attribute(id element, CFStringRef name, CFTypeRef value) {
    AXError status = AXUIElementSetAttributeValue((__bridge AXUIElementRef)element, name, value);
    require(status == kAXErrorSuccess, [NSString stringWithFormat:@"Could not set %@ (%d)", (__bridge NSString *)name, status]);
}

static CGRect frame(id window) {
    CGPoint origin;
    CGSize size;
    id pointValue = attribute(window, kAXPositionAttribute);
    id sizeValue = attribute(window, kAXSizeAttribute);
    if (!pointValue || !sizeValue ||
        !AXValueGetValue((__bridge AXValueRef)pointValue, kAXValueCGPointType, &origin) ||
        !AXValueGetValue((__bridge AXValueRef)sizeValue, kAXValueCGSizeType, &size)) return CGRectNull;
    return (CGRect){ origin, size };
}

static void expect_frame(id app, CGRect expected, NSString *step) {
    __block CGRect actual = CGRectNull;
    @try {
        wait_for(step, ^BOOL{
            actual = frame(attribute(app, kAXMainWindowAttribute));
            return CGRectEqualToRect(actual, expected);
        });
    } @catch (NSException *error) {
        require(NO, [NSString stringWithFormat:@"%@. Expected %@, found %@",
            error.reason, NSStringFromRect(expected), NSStringFromRect(actual)]);
    }
    puts(step.UTF8String);
}

static NSRunningApplication *launch(NSURL *bundle) {
    NSWorkspaceOpenConfiguration *config = NSWorkspaceOpenConfiguration.configuration;
    config.activates = YES;
    config.createsNewApplicationInstance = YES;
    config.arguments = @[@"-ApplePersistenceIgnoreState", @"YES", @"-AppleLanguages", @"(en)"];
    __block NSRunningApplication *instance;
    __block NSError *launchError;
    [NSWorkspace.sharedWorkspace openApplicationAtURL:bundle configuration:config
        completionHandler:^(NSRunningApplication *app, NSError *error) {
            // The completion can run off the main thread.
            dispatch_async(dispatch_get_main_queue(), ^{
                instance = app;
                launchError = error;
            });
        }];
    wait_for(@"LaunchServices", ^BOOL{ return instance || launchError; });
    require(instance != nil, launchError.localizedDescription);
    return instance;
}

static void quit(NSRunningApplication *app) {
    // Accessibility can expose the first window before AppKit finishes launching.
    wait_for(@"AppKit to finish launching", ^BOOL{ return app.finishedLaunching; });
    require([app terminate], @"Could not request Quit");
    wait_for(@"Ummka to quit", ^BOOL{ return app.terminated; });
}

static void zoom(NSRunningApplication *process, id app) {
    // The Window menu sends Zoom to the key window via the responder chain.
    wait_for(@"the main window to receive focus", ^BOOL{
        id focused = attribute(app, kAXFocusedWindowAttribute);
        id main = attribute(app, kAXMainWindowAttribute);
        return process.active && focused && main && CFEqual((__bridge CFTypeRef)focused, (__bridge CFTypeRef)main);
    });
    id menuBar = attribute(app, kAXMenuBarAttribute);
    for (id menuItem in attribute(menuBar, kAXChildrenAttribute)) {
        if (![attribute(menuItem, kAXTitleAttribute) isEqualToString:@"Window"]) continue;
        id menu = [attribute(menuItem, kAXChildrenAttribute) firstObject];
        for (id item in attribute(menu, kAXChildrenAttribute)) {
            if (![attribute(item, kAXTitleAttribute) isEqualToString:@"Zoom"]) continue;
            AXError status = AXUIElementPerformAction((__bridge AXUIElementRef)item, kAXPressAction);
            require(status == kAXErrorSuccess, [NSString stringWithFormat:@"Zoom failed (%d)", status]);
            return;
        }
    }
    require(NO, @"The Window menu did not offer Zoom");
}

static id accessibility_app(NSRunningApplication *app) {
    return CFBridgingRelease(AXUIElementCreateApplication(app.processIdentifier));
}

static BOOL saved_mode(NSString *domain, CFStringRef key, Boolean *valid) {
    CFStringRef bundleId = (__bridge CFStringRef)domain;
    CFPreferencesAppSynchronize(bundleId);
    return CFPreferencesGetAppBooleanValue(key, bundleId, valid);
}

static void report_saved_frame(NSString *domain, NSString *step) {
    CFStringRef bundleId = (__bridge CFStringRef)domain;
    CFPreferencesAppSynchronize(bundleId);
    id saved = CFBridgingRelease(CFPreferencesCopyAppValue(CFSTR("NSWindow Frame MainWindow"), bundleId));
    printf("%s: %s\n", step.UTF8String, [[saved description] UTF8String] ?: "no saved frame");
}

static void expect_zoomed(id app, NSString *domain, CGRect ordinary, NSString *step) {
    wait_for(step, ^BOOL{
        CGRect current = frame(attribute(app, kAXMainWindowAttribute));
        return !CGRectIsNull(current) && current.size.width > ordinary.size.width &&
            saved_mode(domain, CFSTR("MainWindowZoomed"), NULL);
    });
    puts(step.UTF8String);
}

static id expect_fullscreen(id app, NSString *domain, CGFloat ordinaryWidth) {
    __block id window;
    wait_for(@"a completed fullscreen transition", ^BOOL{
        window = attribute(app, kAXMainWindowAttribute);
        if (![attribute(window, CFSTR("AXFullScreen")) boolValue]) return NO;
        CGRect current = frame(window);
        if (CGRectIsNull(current) || current.size.width <= ordinaryWidth) return NO;
        return saved_mode(domain, CFSTR("MainWindowFullscreen"), NULL);
    });
    return window;
}

static void expect_fullscreen_exit(NSString *domain) {
    // AppKit restores the frame before it posts the completion notification.
    wait_for(@"the fullscreen exit to be recorded", ^BOOL{
        Boolean valid = false;
        BOOL fullscreen = saved_mode(domain, CFSTR("MainWindowFullscreen"), &valid);
        return valid && !fullscreen;
    });
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2 || !AXIsProcessTrusted()) {
            fputs("Pass an isolated .app and give the test runner Accessibility access.\n", stderr);
            return 1;
        }
        NSURL *bundle = [NSURL fileURLWithPath:@(argv[1]) isDirectory:YES];
        NSString *domain = [NSBundle bundleWithURL:bundle].bundleIdentifier;
        if (![domain hasPrefix:@"io.github.muxx.ummka.window-state-check."]) return 1;
        NSRunningApplication *process = nil;
        @try {
            CGRect ordinary = CGRectMake(80, 110, 640, 536);
            process = launch(bundle);
            id app = accessibility_app(process);
            __block id window;
            wait_for(@"the main window", ^BOOL{
                window = attribute(app, kAXMainWindowAttribute);
                return !CGRectIsNull(frame(window));
            });
            CFTypeRef size = AXValueCreate(kAXValueCGSizeType, &ordinary.size);
            CFTypeRef position = AXValueCreate(kAXValueCGPointType, &ordinary.origin);
            set_attribute(window, kAXSizeAttribute, (__bridge CFTypeRef)CFBridgingRelease(size));
            set_attribute(window, kAXPositionAttribute, (__bridge CFTypeRef)CFBridgingRelease(position));
            expect_frame(app, ordinary, @"Changed the ordinary frame");
            quit(process);
            report_saved_frame(domain, @"Ordinary frame after Quit");

            process = launch(bundle);
            app = accessibility_app(process);
            expect_frame(app, ordinary, @"Restored the ordinary frame");
            zoom(process, app);
            expect_zoomed(app, domain, ordinary, @"Zoomed before quitting");
            quit(process);

            process = launch(bundle);
            app = accessibility_app(process);
            // AppKit chooses the standard frame from the current desktop work area.
            // A single native Zoom must toggle back to the exact saved user frame.
            expect_zoomed(app, domain, ordinary, @"Restored the zoomed window");
            zoom(process, app);
            expect_frame(app, ordinary, @"Recovered the ordinary frame after unzooming");
            set_attribute(attribute(app, kAXMainWindowAttribute), CFSTR("AXFullScreen"), kCFBooleanTrue);
            expect_fullscreen(app, domain, ordinary.size.width);
            quit(process);
            report_saved_frame(domain, @"Ordinary frame after quitting fullscreen");

            require(!saved_mode(domain, CFSTR("MainWindowZoomed"), NULL),
                @"Entering fullscreen from the ordinary frame must preserve the ordinary zoom setting");
            process = launch(bundle);
            app = accessibility_app(process);
            window = expect_fullscreen(app, domain, ordinary.size.width);
            report_saved_frame(domain, @"Ordinary frame after restoring fullscreen");
            set_attribute(window, CFSTR("AXFullScreen"), kCFBooleanFalse);
            expect_frame(app, ordinary, @"Recovered the ordinary frame after restoring and leaving fullscreen");
            expect_fullscreen_exit(domain);
            quit(process);

            Boolean valid = false;
            BOOL fullscreen = saved_mode(domain, CFSTR("MainWindowFullscreen"), &valid);
            require(valid && !fullscreen, @"Leaving fullscreen must save the ordinary mode before relaunch");
            process = launch(bundle);
            app = accessibility_app(process);
            expect_frame(app, ordinary, @"Restored the ordinary frame after leaving fullscreen and relaunching");
            require(![attribute(attribute(app, kAXMainWindowAttribute), CFSTR("AXFullScreen")) boolValue],
                @"The relaunched window must stay in ordinary mode");

            zoom(process, app);
            expect_zoomed(app, domain, ordinary, @"Zoomed before entering fullscreen");
            set_attribute(attribute(app, kAXMainWindowAttribute), CFSTR("AXFullScreen"), kCFBooleanTrue);
            expect_fullscreen(app, domain, ordinary.size.width);
            quit(process);

            require(saved_mode(domain, CFSTR("MainWindowZoomed"), NULL),
                @"Entering fullscreen from Zoom must preserve the zoom setting");
            process = launch(bundle);
            app = accessibility_app(process);
            window = expect_fullscreen(app, domain, ordinary.size.width);
            set_attribute(window, CFSTR("AXFullScreen"), kCFBooleanFalse);
            expect_fullscreen_exit(domain);
            expect_zoomed(app, domain, ordinary, @"Recovered Zoom after restoring and leaving fullscreen");
            zoom(process, app);
            expect_frame(app, ordinary, @"Recovered the ordinary frame after leaving fullscreen and unzooming");
            quit(process);
        } @catch (NSException *error) {
            fprintf(stderr, "%s\n", error.reason.UTF8String);
            if (process && !process.terminated) [process forceTerminate];
            return 1;
        }
    }
    return 0;
}
