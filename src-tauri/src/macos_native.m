#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <QuartzCore/QuartzCore.h>
#import <Security/Security.h>
#include <stdint.h>
#include <sys/stat.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>

static void copy_nsstring_utf8(NSString *str, char *buf, size_t cap) {
    if (!buf || cap == 0) return;
    if (!str) {
        buf[0] = '\0';
        return;
    }
    const char *utf8 = [str UTF8String];
    if (!utf8) {
        buf[0] = '\0';
        return;
    }
    size_t len = strlen(utf8);
    if (len >= cap) {
        len = cap - 1;
    }
    memcpy(buf, utf8, len);
    buf[len] = '\0';
}

int linkr2_biometrics_available(int *biometry_type_out) {
    @autoreleasepool {
        LAContext *ctx = [[LAContext alloc] init];
        NSError *err = nil;
        BOOL ok = [ctx canEvaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics error:&err];
        if (biometry_type_out) {
            *biometry_type_out = ok ? (int)ctx.biometryType : 0;
        }
        return ok ? 1 : 0;
    }
}

int linkr2_biometrics_evaluate(const char *reason_cstr, char *err_buf, size_t err_buf_len) {
    @autoreleasepool {
        if (err_buf && err_buf_len > 0) {
            err_buf[0] = '\0';
        }
        NSString *reason = reason_cstr ? [NSString stringWithUTF8String:reason_cstr] : @"Unlock LinkR2 vault";
        if (!reason || reason.length == 0) {
            reason = @"Unlock LinkR2 vault";
        }
        LAContext *ctx = [[LAContext alloc] init];
        ctx.localizedFallbackTitle = @"";
        NSError *availErr = nil;
        if (![ctx canEvaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics error:&availErr]) {
            copy_nsstring_utf8(availErr.localizedDescription ?: @"Biometrics unavailable", err_buf, err_buf_len);
            return -1;
        }

        __block int outcome = -1;
        __block NSString *errText = nil;
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);

        [ctx evaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics
            localizedReason:reason
                      reply:^(BOOL success, NSError * _Nullable error) {
            if (success) {
                outcome = 0;
            } else if (error.code == LAErrorUserCancel || error.code == LAErrorUserFallback) {
                outcome = 1;
                errText = error.localizedDescription ?: @"Canceled";
            } else if (error.code == LAErrorAppCancel || error.code == LAErrorSystemCancel || error.code == LAErrorNotInteractive) {
                outcome = 2;
                errText = error.localizedDescription ?: @"Interrupted";
            } else {
                outcome = -1;
                errText = error.localizedDescription ?: @"Biometric authentication failed";
            }
            dispatch_semaphore_signal(sem);
        }];

        dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
        if (outcome != 0 && errText) {
            copy_nsstring_utf8(errText, err_buf, err_buf_len);
        }
        return outcome;
    }
}

static NSMutableDictionary *keychain_base_query(const char *service_cstr, const char *account_cstr) {
    NSString *service = [NSString stringWithUTF8String:service_cstr ?: ""];
    NSString *account = [NSString stringWithUTF8String:account_cstr ?: ""];
    return [@{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: service ?: @"",
        (__bridge id)kSecAttrAccount: account ?: @"",
    } mutableCopy];
}

int linkr2_keychain_set(const char *service, const char *account, const uint8_t *data, size_t len) {
    @autoreleasepool {
        if (!data || len == 0) return -1;
        NSMutableDictionary *delQuery = keychain_base_query(service, account);
        SecItemDelete((__bridge CFDictionaryRef)delQuery);

        NSMutableDictionary *addQuery = keychain_base_query(service, account);
        addQuery[(__bridge id)kSecValueData] = [NSData dataWithBytes:data length:len];
        addQuery[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly;

        OSStatus status = SecItemAdd((__bridge CFDictionaryRef)addQuery, NULL);
        return (int)status;
    }
}

int linkr2_keychain_has(const char *service, const char *account) {
    @autoreleasepool {
        NSMutableDictionary *query = keychain_base_query(service, account);
        query[(__bridge id)kSecReturnAttributes] = @YES;
        query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
        OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, NULL);
        return status == errSecSuccess ? 1 : 0;
    }
}

int linkr2_keychain_get(const char *service, const char *account, uint8_t *out_buf, size_t out_cap, size_t *out_len) {
    @autoreleasepool {
        if (out_len) *out_len = 0;
        if (!out_buf || out_cap == 0) return -1;

        NSMutableDictionary *query = keychain_base_query(service, account);
        query[(__bridge id)kSecReturnData] = @YES;
        query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;

        CFTypeRef result = NULL;
        OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
        if (status != errSecSuccess || !result) {
            return (int)(status == errSecSuccess ? -1 : status);
        }

        id obj = (__bridge_transfer id)result;
        if (![obj isKindOfClass:[NSData class]]) {
            return -1;
        }
        NSData *data = (NSData *)obj;
        if (data.length == 0 || data.length > out_cap) {
            return -1;
        }
        memcpy(out_buf, data.bytes, data.length);
        if (out_len) *out_len = (size_t)data.length;
        return 0;
    }
}

int linkr2_keychain_delete(const char *service, const char *account) {
    @autoreleasepool {
        NSMutableDictionary *query = keychain_base_query(service, account);
        OSStatus status = SecItemDelete((__bridge CFDictionaryRef)query);
        if (status == errSecSuccess || status == errSecItemNotFound) {
            return 0;
        }
        return (int)status;
    }
}

int linkr2_clipboard_set_text(const char *utf8) {
    @autoreleasepool {
        NSString *text = utf8 ? [NSString stringWithUTF8String:utf8] : @"";
        if (!text) return -1;
        NSPasteboard *pb = [NSPasteboard generalPasteboard];
        [pb clearContents];
        BOOL ok = [pb setString:text forType:NSPasteboardTypeString];
        return ok ? 0 : -1;
    }
}

static int export_malloc_data(NSData *data, const char *kind, const char *name,
                              uint8_t **out_bytes, size_t *out_len,
                              char *kind_buf, size_t kind_cap,
                              char *name_buf, size_t name_cap) {
    if (!data || data.length == 0 || !out_bytes || !out_len) return 0;
    uint8_t *buf = (uint8_t *)malloc(data.length);
    if (!buf) return -1;
    memcpy(buf, data.bytes, data.length);
    *out_bytes = buf;
    *out_len = (size_t)data.length;
    if (kind_buf && kind_cap > 0) {
        copy_nsstring_utf8([NSString stringWithUTF8String:kind ?: ""], kind_buf, kind_cap);
    }
    if (name_buf && name_cap > 0) {
        copy_nsstring_utf8([NSString stringWithUTF8String:name ?: ""], name_buf, name_cap);
    }
    return 1;
}

static BOOL linkr2_font_has_even_ascii_advances(CTFontRef font) {
    static const UniChar sample[] = {
        'i', 'l', 'M', 'W', '0', '1', '@', '#', '_', '.'
    };
    const size_t count = sizeof(sample) / sizeof(sample[0]);
    CGGlyph glyphs[10];
    CGSize advances[10];
    if (!font || !CTFontGetGlyphsForCharacters(font, sample, glyphs, count)) return NO;
    CTFontGetAdvancesForGlyphs(font, kCTFontOrientationDefault, glyphs, advances, count);
    if (advances[0].width <= 0) return NO;
    for (size_t index = 0; index < count; index++) {
        if (glyphs[index] == 0 || advances[index].width <= 0 ||
            fabs(advances[index].width - advances[0].width) > 0.01) {
            return NO;
        }
    }
    return YES;
}

int linkr2_system_fonts(uint8_t **out_bytes, size_t *out_len) {
    @autoreleasepool {
        CTFontCollectionRef collection = CTFontCollectionCreateFromAvailableFonts(NULL);
        if (!collection) return -1;
        NSArray *faces = CFBridgingRelease(CTFontCollectionCreateMatchingFontDescriptors(collection));
        CFRelease(collection);
        if (!faces) return -1;
        NSMutableDictionary *families = [NSMutableDictionary dictionary];
        for (id face in faces) {
            CTFontDescriptorRef descriptor = (__bridge CTFontDescriptorRef)face;
            NSString *name = CFBridgingRelease(CTFontDescriptorCopyAttribute(descriptor, kCTFontFamilyNameAttribute));
            if (!name.length || [name hasPrefix:@"."] || [name hasPrefix:@"#"]) continue;
            NSDictionary *traits = CFBridgingRelease(CTFontDescriptorCopyAttribute(descriptor, kCTFontTraitsAttribute));
            BOOL mono = ([traits[(__bridge NSString *)kCTFontSymbolicTrait] unsignedIntValue] & kCTFontTraitMonoSpace) != 0;
            if (families[name]) {
                if (mono) families[name][@"mono"] = @YES;
                continue;
            }
            NSString *label = CFBridgingRelease(CTFontDescriptorCopyLocalizedAttribute(descriptor, kCTFontFamilyNameAttribute, NULL));
            families[name] = [@{@"family": name, @"label": label ?: name, @"mono": @(mono)} mutableCopy];
        }
        // A few installed mono families do not expose kCTFontTraitMonoSpace
        // on any face (for example Comic Code, Paper Mono and LXGW WenKai
        // Mono TC). If the family name advertises a mono/coding font, verify
        // its Latin glyph advances before including it in the mono picker.
        for (NSString *name in families.allKeys) {
            if ([families[name][@"mono"] boolValue]) continue;
            NSRange hint = [name rangeOfString:@"mono" options:NSCaseInsensitiveSearch];
            if (hint.location == NSNotFound) {
                hint = [name rangeOfString:@"code" options:NSCaseInsensitiveSearch];
            }
            if (hint.location == NSNotFound) continue;
            CTFontRef font = CTFontCreateWithName((__bridge CFStringRef)name, 16.0, NULL);
            if (!font) continue;
            if (linkr2_font_has_even_ascii_advances(font)) {
                families[name][@"mono"] = @YES;
            }
            CFRelease(font);
        }
        NSData *data = [NSJSONSerialization dataWithJSONObject:families.allValues options:0 error:NULL];
        return export_malloc_data(data, NULL, NULL, out_bytes, out_len, NULL, 0, NULL, 0);
    }
}

int linkr2_clipboard_read(uint8_t **out_bytes, size_t *out_len,
                          char *kind_buf, size_t kind_cap,
                          char *name_buf, size_t name_cap) {
    @autoreleasepool {
        if (!out_bytes || !out_len) return -1;
        *out_bytes = NULL;
        *out_len = 0;
        if (kind_buf && kind_cap > 0) kind_buf[0] = '\0';
        if (name_buf && name_cap > 0) name_buf[0] = '\0';

        NSPasteboard *pb = [NSPasteboard generalPasteboard];

        NSArray<NSURL *> *urls = [pb readObjectsForClasses:@[[NSURL class]]
                                                   options:@{ NSPasteboardURLReadingFileURLsOnlyKey: @YES }];
        if (urls.count > 0) {
            NSMutableArray<NSString *> *paths = [NSMutableArray array];
            NSFileManager *fm = [NSFileManager defaultManager];
            for (NSURL *url in urls) {
                NSString *path = url.path;
                if (!path || path.length == 0) continue;
                BOOL isDir = NO;
                if ([fm fileExistsAtPath:path isDirectory:&isDir] && !isDir) {
                    [paths addObject:path];
                    if (paths.count >= 10) break;
                }
            }
            if (paths.count > 0) {
                NSData *jsonData = [NSJSONSerialization dataWithJSONObject:paths options:0 error:nil];
                if (jsonData.length > 0) {
                    return export_malloc_data(jsonData, "file_paths", "clipboard-files.json",
                                              out_bytes, out_len, kind_buf, kind_cap, name_buf, name_cap);
                }
            }
        }

        NSArray<NSArray<NSString *> *> *imageCandidates = @[
            @[ NSPasteboardTypePNG, @"clipboard.png" ],
            @[ @"public.jpeg", @"clipboard.jpg" ],
            @[ @"public.webp", @"clipboard.webp" ],
            @[ @"com.compuserve.gif", @"clipboard.gif" ],
        ];
        for (NSArray<NSString *> *candidate in imageCandidates) {
            NSData *raw = [pb dataForType:candidate[0]];
            if (raw.length > 0) {
                return export_malloc_data(raw, "image", [candidate[1] UTF8String],
                                          out_bytes, out_len, kind_buf, kind_cap, name_buf, name_cap);
            }
        }

        NSData *tiffData = [pb dataForType:NSPasteboardTypeTIFF];
        if (tiffData.length > 0) {
            NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiffData];
            NSData *pngData = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (pngData.length > 0) {
                return export_malloc_data(pngData, "image", "clipboard.png",
                                          out_bytes, out_len, kind_buf, kind_cap, name_buf, name_cap);
            }
        }

        return 0;
    }
}

void linkr2_free_buffer(uint8_t *ptr) {
    if (ptr) {
        free(ptr);
    }
}

typedef void (*linkr2_hotkey_fn)(void);
static linkr2_hotkey_fn g_hotkey_callback = NULL;
static EventHotKeyRef g_hotkey_ref = NULL;
static EventHandlerRef g_hotkey_handler = NULL;

static OSStatus linkr2_carbon_hotkey_handler(EventHandlerCallRef nextHandler, EventRef theEvent, void *userData) {
    (void)nextHandler;
    (void)userData;
    EventHotKeyID hkId;
    if (GetEventParameter(theEvent, kEventParamDirectObject, typeEventHotKeyID, NULL, sizeof(hkId), NULL, &hkId) == noErr) {
        if (hkId.signature == 'LKR2' && hkId.id == 1 && g_hotkey_callback) {
            g_hotkey_callback();
        }
    }
    return noErr;
}

void linkr2_set_hotkey_callback(linkr2_hotkey_fn callback) {
    g_hotkey_callback = callback;
}

int linkr2_register_hotkey(uint32_t key_code, uint32_t modifiers) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (g_hotkey_ref != NULL) {
            UnregisterEventHotKey(g_hotkey_ref);
            g_hotkey_ref = NULL;
        }
        if (key_code == UINT32_MAX) {
            return;
        }
        if (g_hotkey_handler == NULL) {
            EventTypeSpec eventType;
            eventType.eventClass = kEventClassKeyboard;
            eventType.eventKind = kEventHotKeyPressed;
            InstallApplicationEventHandler(&linkr2_carbon_hotkey_handler, 1, &eventType, NULL, &g_hotkey_handler);
        }
        EventHotKeyID hkId;
        hkId.signature = 'LKR2';
        hkId.id = 1;
        RegisterEventHotKey((UInt32)key_code, (UInt32)modifiers, hkId, GetApplicationEventTarget(), 0, &g_hotkey_ref);
    });
    return 0;
}

void linkr2_activate_app(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSApp activateIgnoringOtherApps:YES];
    });
}

static void linkr2_clear_webview_background(NSView *view) {
    if (!view) return;
    NSString *cls = NSStringFromClass([view class]);
    if ([cls containsString:@"WKWebView"]) {
        @try {
            [view setValue:@NO forKey:@"drawsBackground"];
        } @catch (NSException *ignored) {}
    }
    for (NSView *sub in view.subviews) {
        linkr2_clear_webview_background(sub);
    }
}

void linkr2_style_popover_window(void *ns_window_ptr, double corner_radius, int theme_mode) {
    if (!ns_window_ptr) return;
    NSWindow *win = (__bridge NSWindow *)ns_window_ptr;
    void (^apply)(void) = ^{
        win.opaque = NO;
        win.backgroundColor = [NSColor clearColor];
        win.hasShadow = YES;
        win.collectionBehavior =
            NSWindowCollectionBehaviorCanJoinAllSpaces |
            NSWindowCollectionBehaviorTransient |
            NSWindowCollectionBehaviorFullScreenAuxiliary;

        if (theme_mode == 1) {
            win.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
        } else if (theme_mode == 0) {
            win.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
        } else {
            win.appearance = nil;
        }

        NSView *content = win.contentView;
        if (content) {
            content.wantsLayer = YES;
            content.layer.cornerRadius = (CGFloat)corner_radius;
            content.layer.masksToBounds = YES;
            if (@available(macOS 10.15, *)) {
                content.layer.cornerCurve = kCACornerCurveContinuous;
            }
            content.layer.backgroundColor = [NSColor clearColor].CGColor;

            // Install or update a native behind-window NSVisualEffectView for
            // authentic macOS frosted glass translucency beneath the WKWebView.
            NSVisualEffectView *vev = nil;
            for (NSView *sub in content.subviews) {
                if ([sub isKindOfClass:[NSVisualEffectView class]] &&
                    [sub.identifier isEqualToString:@"linkr2.popover.vibrancy"]) {
                    vev = (NSVisualEffectView *)sub;
                    break;
                }
            }
            if (!vev) {
                vev = [[NSVisualEffectView alloc] initWithFrame:content.bounds];
                vev.identifier = @"linkr2.popover.vibrancy";
                vev.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
                [content addSubview:vev positioned:NSWindowBelow relativeTo:nil];
            }
            vev.frame = content.bounds;
            vev.blendingMode = NSVisualEffectBlendingModeBehindWindow;
            vev.state = NSVisualEffectStateActive;
            if (theme_mode == 1) {
                vev.material = NSVisualEffectMaterialHUDWindow;
            } else {
                vev.material = NSVisualEffectMaterialPopover;
            }
            vev.wantsLayer = YES;
            vev.layer.cornerRadius = (CGFloat)corner_radius;
            vev.layer.masksToBounds = YES;
            if (@available(macOS 10.15, *)) {
                vev.layer.cornerCurve = kCACornerCurveContinuous;
            }

            linkr2_clear_webview_background(content);
        }
        [win invalidateShadow];
    };
    if ([NSThread isMainThread]) {
        apply();
    } else {
        dispatch_async(dispatch_get_main_queue(), apply);
    }
}

// Native macOS directory picker (NSOpenPanel).
// Returns: 1 = picked (path written to out_buf), 0 = canceled, -1 = error.
int linkr2_pick_directory(
    const char *title_utf8,
    const char *default_dir_utf8,
    char *out_buf,
    size_t out_cap
) {
    if (!out_buf || out_cap == 0) return -1;
    out_buf[0] = '\0';

    NSString *title = title_utf8 ? [NSString stringWithUTF8String:title_utf8] : @"选择文件夹";
    NSString *defaultDir = (default_dir_utf8 && default_dir_utf8[0] != '\0')
        ? [NSString stringWithUTF8String:default_dir_utf8]
        : nil;

    __block int result = 0;
    __block NSString *selectedPath = nil;

    void (^runPanel)(void) = ^{
        @autoreleasepool {
            [NSApp activateIgnoringOtherApps:YES];
            NSOpenPanel *panel = [NSOpenPanel openPanel];
            panel.canChooseFiles = NO;
            panel.canChooseDirectories = YES;
            panel.canCreateDirectories = YES;
            panel.allowsMultipleSelection = NO;
            panel.showsHiddenFiles = NO;
            panel.title = title;
            panel.prompt = @"选择";
            if (defaultDir.length > 0) {
                panel.directoryURL = [NSURL fileURLWithPath:defaultDir isDirectory:YES];
            }
            NSModalResponse resp = [panel runModal];
            if (resp == NSModalResponseOK && panel.URL != nil) {
                selectedPath = [panel.URL.path copy];
                result = 1;
            } else {
                result = 0;
            }
        }
    };

    if ([NSThread isMainThread]) {
        runPanel();
    } else {
        dispatch_sync(dispatch_get_main_queue(), runPanel);
    }

    if (result == 1 && selectedPath != nil) {
        const char *utf8 = [selectedPath UTF8String];
        if (!utf8 || strlen(utf8) + 1 > out_cap) {
            return -1;
        }
        strlcpy(out_buf, utf8, out_cap);
    }
    return result;
}

// Reveal a file or folder in macOS Finder.
int linkr2_reveal_in_finder(const char *path_utf8) {
    if (!path_utf8 || path_utf8[0] == '\0') return 0;
    @autoreleasepool {
        NSString *path = [NSString stringWithUTF8String:path_utf8];
        if (!path) return 0;
        NSURL *url = [NSURL fileURLWithPath:path];
        BOOL isDir = NO;
        BOOL exists = [[NSFileManager defaultManager] fileExistsAtPath:path isDirectory:&isDir];
        if (!exists) return 0;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (isDir) {
                [[NSWorkspace sharedWorkspace] openURL:url];
            } else {
                [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[url]];
            }
        });
        return 1;
    }
}

// Safely move a file or folder to the macOS Trash.
// Returns: 1 = moved to trash, 0 = failed (err_buf populated).
int linkr2_trash_item(const char *path_utf8, uint64_t dev, uint64_t ino, int64_t ctime_sec, int64_t nanos, char *err_buf, size_t err_cap) {
    if (err_buf && err_cap > 0) err_buf[0] = '\0';
    if (!path_utf8 || path_utf8[0] == '\0') return 0;
    @autoreleasepool {
        NSString *path = [NSString stringWithUTF8String:path_utf8];
        if (!path) return 0;
        NSURL *url = [NSURL fileURLWithPath:path];
        NSError *error = nil;
        // Bind to the filesystem object, not a path that a concurrent rename can reuse.
        NSURL *reference = [url fileReferenceURL];
        struct stat st;
        if (!reference || lstat(path_utf8, &st) != 0 || S_ISLNK(st.st_mode) ||
            (uint64_t)st.st_dev != dev || st.st_ino != ino ||
            st.st_ctimespec.tv_sec != ctime_sec || st.st_ctimespec.tv_nsec != nanos) {
            copy_nsstring_utf8(@"文件已变更，已保留。", err_buf, err_cap);
            return 0;
        }
        BOOL ok = [[NSFileManager defaultManager] trashItemAtURL:reference resultingItemURL:nil error:&error];
        if (!ok && error && err_buf && err_cap > 0) {
            const char *msg = [[error localizedDescription] UTF8String];
            if (msg) strlcpy(err_buf, msg, err_cap);
        }
        return ok ? 1 : 0;
    }
}
