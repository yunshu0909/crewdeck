// The service is fixed. Only the account and operation go in argv. Secret bytes
// travel through anonymous pipes, never the shell, diagnostic output or a file.
#import <Foundation/Foundation.h>
#import <Security/Security.h>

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
      if (SecItemCopyMatching((__bridge CFDictionaryRef)query, &result) != errSecSuccess) return 1;
      NSData *bytes = CFBridgingRelease(result);
      [[NSFileHandle fileHandleWithStandardOutput] writeData:bytes];
      return 0;
    }
    if ([op isEqualToString:@"remove"])
      return SecItemDelete((__bridge CFDictionaryRef)query) == errSecSuccess ? 0 : 1;
    NSData *data = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
    if (!data.length) return 1;
    if ([op isEqualToString:@"add"]) {
      query[(__bridge id)kSecValueData] = data;
      return SecItemAdd((__bridge CFDictionaryRef)query, NULL) == errSecSuccess ? 0 : 1;
    }
    if ([op isEqualToString:@"replace"]) {
      NSDictionary *attrs = @{(__bridge id)kSecValueData: data};
      return SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attrs) == errSecSuccess ? 0 : 1;
    }
    return 1;
  }
}
