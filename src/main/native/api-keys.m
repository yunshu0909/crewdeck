// The service is fixed. Only the account and operation go in argv. Secret bytes
// travel through anonymous pipes, never the shell, diagnostic output or a file.
#import <Foundation/Foundation.h>
#import <Security/Security.h>

// Exit codes shared with vault.ts. Only an explicit not-found permits local cleanup.
static int exitCode(OSStatus status) {
  switch (status) {
    case errSecSuccess: return 0;
    case errSecItemNotFound: return 2;
    case errSecAuthFailed:
    case errSecUserCanceled:
    case errSecInteractionNotAllowed: return 3;
    case errSecDuplicateItem: return 4;
    default: return 1;
  }
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    if (argc != 3) return 1;
    NSString *op = [NSString stringWithUTF8String:argv[1]];
    NSString *account = [NSString stringWithUTF8String:argv[2]];
    if (!account.length) return 1;
    NSMutableDictionary *query = [@{
      (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
      (__bridge id)kSecAttrService: @"com.crewdeck.employee-api-keys",
      (__bridge id)kSecAttrAccount: account
    } mutableCopy];
    if ([op isEqualToString:@"read"]) {
      query[(__bridge id)kSecReturnData] = @YES;
      CFTypeRef result = NULL;
      OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
      if (status != errSecSuccess) return exitCode(status);
      NSData *bytes = CFBridgingRelease(result);
      [[NSFileHandle fileHandleWithStandardOutput] writeData:bytes];
      return 0;
    }
    if ([op isEqualToString:@"remove"])
      return exitCode(SecItemDelete((__bridge CFDictionaryRef)query));
    NSData *data = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
    if (!data.length) return 1;
    if ([op isEqualToString:@"add"]) {
      query[(__bridge id)kSecValueData] = data;
      return exitCode(SecItemAdd((__bridge CFDictionaryRef)query, NULL));
    }
    if ([op isEqualToString:@"replace"]) {
      NSDictionary *attrs = @{(__bridge id)kSecValueData: data};
      return exitCode(SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attrs));
    }
    return 1;
  }
}
