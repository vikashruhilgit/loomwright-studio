// What Electron can't ask of macOS for the window above other apps (`electron/floating.ts`, D323). Built by
// `scripts/build-floating-window.mjs` and loaded into Studio's own process, so it does only this, to the window it is given:
//
//   0  whether this macOS knows the request below at all
//   1  a click on the window doesn't bring Studio to the front
//   2  the window gets the keyboard, and the app in front stays in front
//   3  it no longer has a right to it
//
// The first is a request of AppKit's own that Apple doesn't document (`_setPreventsActivation:`). AppKit makes it itself for a
// panel that is created so, and Electron's panels are not: a click on one takes the keyboard away from the app in front, and they
// also stay above an app that fills the screen. Without it the answer is no, and then Studio doesn't float (`electron/floating.ts`).
#import <AppKit/AppKit.h>
#import <objc/runtime.h>

// Node's own interface for such a part, the six calls of it that are used here. It is the same in every version.
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_value_int32(napi_env, napi_value, int32_t *);
extern int napi_is_buffer(napi_env, napi_value, bool *);
extern int napi_get_buffer_info(napi_env, napi_value, void **, size_t *);
extern int napi_get_boolean(napi_env, bool, napi_value *);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);

@interface NSWindow (Undocumented)
- (void)_setPreventsActivation:(BOOL)prevents;
@end

typedef NSWindowStyleMask (*MaskOf)(id, SEL);
static MaskOf electronsMask = NULL;
static const char HAS_KEYS = 0;

static NSWindowStyleMask maskOf(id self, SEL which) {
  NSWindowStyleMask mask = electronsMask(self, which);
  return objc_getAssociatedObject(self, &HAS_KEYS) == nil ? mask : mask | NSWindowStyleMaskNonactivatingPanel;
}

/// While the window has the keyboard it says that it is a window that doesn't activate its app. Only then: said all the time, macOS
/// would also show it above an app that fills the screen. Every other window of Studio's answers as before.
static void takesKeys(NSWindow *window, BOOL on) {
  if (electronsMask == NULL) {
    // `class` and not the object's real class, which macOS may have put one of its own in front of.
    Class own = window.class;
    Method method = class_getInstanceMethod(own, @selector(styleMask));
    electronsMask = (MaskOf)method_getImplementation(method);
    class_replaceMethod(own, @selector(styleMask), (IMP)maskOf, method_getTypeEncoding(method));
  }
  objc_setAssociatedObject(window, &HAS_KEYS, on ? @YES : nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

/// The view with the page.
static NSView *page(NSView *view) {
  if (view.acceptsFirstResponder && [view conformsToProtocol:@protocol(NSTextInputClient)]) return view;
  for (NSView *inside in view.subviews) {
    NSView *found = page(inside);
    if (found != nil) return found;
  }
  return nil;
}

static BOOL act(NSWindow *window, int32_t what) {
  if (window == nil) return NO;
  switch (what) {
    case 1:
      [window _setPreventsActivation:YES];
      return YES;
    case 2: {
      takesKeys(window, YES);
      [window makeKeyAndOrderFront:nil];
      NSView *view = page(window.contentView);
      if (view != nil) [window makeFirstResponder:view];
      return window.isKeyWindow;
    }
    case 3:
      takesKeys(window, NO);
      return YES;
    default:
      return NO;
  }
}

static napi_value call(napi_env env, napi_callback_info info) {
  size_t count = 2, size = 0;
  napi_value given[2] = {NULL, NULL}, answer = NULL;
  void *handle = NULL;
  int32_t what = -1;
  bool isBuffer = false, done = false;
  BOOL knows = [NSWindow instancesRespondToSelector:@selector(_setPreventsActivation:)];
  if (NSThread.isMainThread && napi_get_cb_info(env, info, &count, given, NULL, NULL) == 0 && count >= 1 && napi_get_value_int32(env, given[0], &what) == 0) {
    if (what == 0) done = knows;
    else if (knows && count == 2 && napi_is_buffer(env, given[1], &isBuffer) == 0 && isBuffer && napi_get_buffer_info(env, given[1], &handle, &size) == 0 && size == sizeof(void *)) {
      // Electron's handle is the address of the window's view.
      done = act(((__bridge NSView *)*(void **)handle).window, what);
    }
  }
  napi_get_boolean(env, done, &answer);
  return answer;
}

__attribute__((visibility("default"))) int32_t node_api_module_get_api_version_v1(void) { return 8; }
__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  napi_value made = NULL;
  return napi_create_function(env, "floatingWindow", (size_t)-1, call, NULL, &made) == 0 ? made : exports;
}
