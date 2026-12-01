#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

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
