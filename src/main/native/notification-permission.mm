#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
#include <node_api.h>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <string>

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

// 系统设置里 Crewdeck 的「标记应用图标」：通知允许了，这个开关也可能默认关着，程序坞就看不到数字。
static napi_value badgeSetting(napi_env env, napi_callback_info info) {
  auto fn = callbackFor(env, info, callStatus);
  if (!fn) return nullptr;
  [UNUserNotificationCenter.currentNotificationCenter
    getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings* settings) {
      napi_call_threadsafe_function(fn, reinterpret_cast<void*>(static_cast<intptr_t>(settings.badgeSetting)), napi_tsfn_nonblocking);
      napi_release_threadsafe_function(fn, napi_tsfn_release);
    }];
  return nullptr;
}

static napi_value request(napi_env env, napi_callback_info info) {
  auto fn = callbackFor(env, info, callJS);
  if (!fn) return nullptr;
  // 角标是单独的授权项：只申请横幅和声音的话，系统角标可能一直被隐藏。
  [UNUserNotificationCenter.currentNotificationCenter
    requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge
    completionHandler:^(BOOL, NSError* error) {
      void* data = (__bridge_retained void*)error;
      if (napi_call_threadsafe_function(fn, data, napi_tsfn_nonblocking) != napi_ok && data) CFRelease(data);
      napi_release_threadsafe_function(fn, napi_tsfn_release);
    }];
  return nullptr;
}

// 用 macOS 自己的程序坞角标：大小、位置和别的软件一致。是否显示由调用方按通知权限决定。
static napi_value setDockBadge(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value value;
  int64_t count = 0;
  napi_get_cb_info(env, info, &argc, &value, nullptr, nullptr);
  if (!argc || napi_get_value_int64(env, value, &count) != napi_ok) return nullptr;

  NSDockTile* tile = NSApp.dockTile;
  tile.badgeLabel = count > 0 ? @(count).stringValue : nil;
  [tile display];
  return nullptr;
}

// Exchange both directories in one filesystem operation. If it fails, both names still point at their old bundles.
static napi_value swapAppBundles(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc != 2) {
    napi_throw_type_error(env, nullptr, "Expected two application paths");
    return nullptr;
  }
  std::string paths[2];
  for (size_t i = 0; i < 2; i++) {
    size_t length = 0;
    if (napi_get_value_string_utf8(env, args[i], nullptr, 0, &length) != napi_ok || length == 0) {
      napi_throw_type_error(env, nullptr, "Expected an application path");
      return nullptr;
    }
    paths[i].resize(length + 1);
    napi_get_value_string_utf8(env, args[i], paths[i].data(), paths[i].size(), &length);
  }
  if (renamex_np(paths[0].c_str(), paths[1].c_str(), RENAME_SWAP) != 0) {
    napi_throw_error(env, nullptr, std::strerror(errno));
  }
  return nullptr;
}

NAPI_MODULE_INIT() {
  const napi_property_descriptor methods[] = {
    {"status", nullptr, status, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"badgeSetting", nullptr, badgeSetting, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"request", nullptr, request, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"setDockBadge", nullptr, setDockBadge, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"swapAppBundles", nullptr, swapAppBundles, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods);
  return exports;
}
