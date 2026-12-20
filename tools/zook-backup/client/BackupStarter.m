// A stable, narrowly scoped macOS privacy identity for the scheduled client.
// The child inherits this application's removable-volume grant.
#import <Foundation/Foundation.h>

int main(void) {
    @autoreleasepool {
        NSString *tool = [NSHomeDirectory() stringByAppendingPathComponent:@".zook/backup/zook-backup"];
        NSTask *task = [[NSTask alloc] init];
        task.executableURL = [NSURL fileURLWithPath:tool];
        task.arguments = @[@"scheduled"];
        task.standardInput = [NSFileHandle fileHandleWithNullDevice];
        if (![task launchAndReturnError:NULL]) return 1;
        [task waitUntilExit];
        return task.terminationStatus;
    }
}
