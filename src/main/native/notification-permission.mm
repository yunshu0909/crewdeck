#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
#include <node_api.h>

static void callJS(napi_env env, napi_value callback, void*, void* data) {
  NSError* error = CFBridgingRelease(data);
  if (!env) return;
  napi_value arg, receiver, result;
  if (error) napi_create_string_utf8(env, error.localizedDescription.UTF8String, NAPI_AUTO_LENGTH, &arg);
  else napi_get_null(env, &arg);
  napi_get_undefined(env, &receiver);
  napi_call_function(env, receiver, callback, 1, &arg, &result);
}

static void callStatus(napi_env env, napi_value callback, void*, void* data) {
  if (!env) return;
  napi_value arg, receiver, result;
  napi_create_int32(env, static_cast<int>(reinterpret_cast<intptr_t>(data)), &arg);
  napi_get_undefined(env, &receiver);
  napi_call_function(env, receiver, callback, 1, &arg, &result);
}

static napi_threadsafe_function callbackFor(napi_env env, napi_callback_info info, napi_threadsafe_function_call_js call) {
  size_t argc = 1;
  napi_value callback, name;
  napi_get_cb_info(env, info, &argc, &callback, nullptr, nullptr);
  napi_create_string_utf8(env, "Crewdeck system notification permission", NAPI_AUTO_LENGTH, &name);
  napi_threadsafe_function fn = nullptr;
  napi_create_threadsafe_function(env, callback, nullptr, name, 0, 1, nullptr, nullptr, nullptr, call, &fn);
  return fn;
}

static napi_value status(napi_env env, napi_callback_info info) {
  auto fn = callbackFor(env, info, callStatus);
  if (!fn) return nullptr;
  [UNUserNotificationCenter.currentNotificationCenter
    getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings* settings) {
      napi_call_threadsafe_function(fn, reinterpret_cast<void*>(static_cast<intptr_t>(settings.authorizationStatus)), napi_tsfn_nonblocking);
      napi_release_threadsafe_function(fn, napi_tsfn_release);
    }];
  return nullptr;
}

static napi_value request(napi_env env, napi_callback_info info) {
  auto fn = callbackFor(env, info, callJS);
  if (!fn) return nullptr;
  [UNUserNotificationCenter.currentNotificationCenter
    requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
    completionHandler:^(BOOL, NSError* error) {
      void* data = (__bridge_retained void*)error;
      if (napi_call_threadsafe_function(fn, data, napi_tsfn_nonblocking) != napi_ok && data) CFRelease(data);
      napi_release_threadsafe_function(fn, napi_tsfn_release);
    }];
  return nullptr;
}

// 数字是 Crewdeck 自己的待办状态。把它画进图标视图，避免系统按通知权限隐藏 badgeLabel。
@interface CrewdeckDockTileView : NSView
@property(nonatomic, copy) NSString* countLabel;
@end

@implementation CrewdeckDockTileView
- (void)drawRect:(NSRect)dirtyRect {
  const NSRect bounds = self.bounds;
  [NSApp.applicationIconImage drawInRect:bounds];
  const CGFloat scale = MIN(NSWidth(bounds), NSHeight(bounds)) / 128;
  NSDictionary* style = @{
    NSFontAttributeName: [NSFont boldSystemFontOfSize:20 * scale],
    NSForegroundColorAttributeName: NSColor.whiteColor,
  };
  const NSSize text = [self.countLabel sizeWithAttributes:style];
  const CGFloat height = 29 * scale;
  const CGFloat width = MAX(height, text.width + 12 * scale);
  const CGFloat inset = 3 * scale;
  const NSRect badge = NSMakeRect(NSMaxX(bounds) - width - inset, NSMaxY(bounds) - height - inset, width, height);
  [NSColor.systemRedColor setFill];
  [[NSBezierPath bezierPathWithRoundedRect:badge xRadius:height / 2 yRadius:height / 2] fill];
  [self.countLabel drawAtPoint:NSMakePoint(NSMidX(badge) - text.width / 2, NSMidY(badge) - text.height / 2)
                 withAttributes:style];
}
@end

static napi_value setDockBadge(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value value;
  int64_t count = 0;
  napi_get_cb_info(env, info, &argc, &value, nullptr, nullptr);
  if (!argc || napi_get_value_int64(env, value, &count) != napi_ok) return nullptr;

  NSDockTile* tile = NSApp.dockTile;
  NSView* old = tile.contentView;
  if (count <= 0) {
    if ([old isKindOfClass:CrewdeckDockTileView.class]) {
      tile.contentView = nil;
      [tile display];
    }
    return nullptr;
  }

  CrewdeckDockTileView* view;
  if ([old isKindOfClass:CrewdeckDockTileView.class]) {
    view = (CrewdeckDockTileView*)old;
  } else {
    const NSSize size = tile.size;
    view = [[CrewdeckDockTileView alloc] initWithFrame:NSMakeRect(0, 0, size.width, size.height)];
    tile.contentView = view;
  }
  view.countLabel = @(count).stringValue;
  [view setNeedsDisplay:YES];
  [tile display];
  return nullptr;
}

NAPI_MODULE_INIT() {
  const napi_property_descriptor methods[] = {
    {"status", nullptr, status, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"request", nullptr, request, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"setDockBadge", nullptr, setDockBadge, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods);
  return exports;
}
