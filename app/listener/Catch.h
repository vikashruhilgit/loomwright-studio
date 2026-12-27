#import <Foundation/Foundation.h>
/// Runs the block; gives back the reason when Apple's sound code raises an exception, which Swift can't catch.
NSString *_Nullable catchReason(void (NS_NOESCAPE ^_Nonnull block)(void));
