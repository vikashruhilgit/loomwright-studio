// Wright's voice, through the interface macOS's own `say` uses (the Speech Synthesis Manager): it reaches every voice
// Settings lists, some of which Apple's newer interface doesn't, and takes the speed in words a minute. The sound goes to
// an audio "file" whose bytes are only ever passed on from memory.
#import "Voice.h"
#import <ApplicationServices/ApplicationServices.h>
#import <AudioToolbox/AudioToolbox.h>
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

const double kVoiceRate = 22050;

typedef struct {
  SInt64 size, start;     // bytes so far, and where the sound begins
  char head[8192];        // the file's own header, which AudioFile reads back
  CFMutableDataRef ready; // sound not handed over yet
  Boolean done;
} Sink;

static OSStatus readBack(void *c, SInt64 at, UInt32 n, void *to, UInt32 *got) {
  Sink *s = c;
  SInt64 end = MIN(MIN(at + n, s->size), (SInt64)sizeof s->head);
  *got = end > at ? (UInt32)(end - at) : 0;
  memcpy(to, s->head + (*got ? at : 0), *got);
  return noErr;
}
static OSStatus take(void *c, SInt64 at, UInt32 n, const void *from, UInt32 *got) {
  Sink *s = c;
  if (at < (SInt64)sizeof s->head) memcpy(s->head + at, from, MIN((SInt64)n, (SInt64)sizeof s->head - at));
  if (s->start > 0 && at + n > s->start) {
    SInt64 skip = MAX(0, s->start - at);
    @synchronized((__bridge id)s->ready) { CFDataAppendBytes(s->ready, (const UInt8 *)from + skip, n - skip); }
  }
  s->size = MAX(s->size, at + n);
  *got = n;
  return noErr;
}
static SInt64 sizeOf(void *c) { return ((Sink *)c)->size; }
static OSStatus resize(void *c, SInt64 n) { ((Sink *)c)->size = n; return noErr; }
static void spoken(SpeechChannel ch, SRefCon c) { ((Sink *)c)->done = true; }

static BOOL find(NSString *name, VoiceSpec *voice) {
  SInt16 n = 0;
  CountVoices(&n);
  for (SInt16 i = 1; i <= n; i++) {
    VoiceDescription d = {.length = sizeof d};
    if (GetIndVoice(i, voice) != noErr || GetVoiceDescription(voice, &d, sizeof d) != noErr) continue;
    NSString *its = [[NSString alloc] initWithBytes:d.name + 1 length:d.name[0] encoding:NSMacOSRomanStringEncoding];
    if ([its isEqualToString:name]) return YES;
  }
  return NO;
}

BOOL speakInMemory(NSString *name, double wordsPerMinute, NSString *text, BOOL (NS_NOESCAPE ^wanted)(void), void (NS_NOESCAPE ^piece)(const float *, NSInteger)) {
  VoiceSpec voice;
  SpeechChannel channel = NULL;
  if (!find(name, &voice) || NewSpeechChannel(&voice, &channel) != noErr) return NO;
  Sink *sink = calloc(1, sizeof *sink);
  sink->ready = (__bridge_retained CFMutableDataRef)[NSMutableData new];
  AudioStreamBasicDescription format = {kVoiceRate, kAudioFormatLinearPCM, kAudioFormatFlagsNativeFloatPacked, 4, 1, 4, 1, 32, 0};
  AudioFileID file = NULL;
  ExtAudioFileRef out = NULL;
  BOOL ok = AudioFileInitializeWithCallbacks(sink, readBack, take, sizeOf, resize, kAudioFileCAFType, &format, 0, &file) == noErr;
  UInt32 size = sizeof sink->start;
  ok = ok && AudioFileGetProperty(file, kAudioFilePropertyDataOffset, &size, &sink->start) == noErr && sink->start > 0;
  ok = ok && ExtAudioFileWrapAudioFileID(file, true, &out) == noErr;
  // "[[" begins a command to the synthesiser. Wright's words are only words.
  NSString *plain = [[text stringByReplacingOccurrencesOfString:@"[[" withString:@" "] stringByReplacingOccurrencesOfString:@"]]" withString:@" "];
  ok = ok && SetSpeechProperty(channel, kSpeechOutputToExtAudioFileProperty, (__bridge CFNumberRef)@((long)out)) == noErr;
  ok = ok && SetSpeechRate(channel, (Fixed)(wordsPerMinute * 65536)) == noErr;
  ok = ok && SetSpeechInfo(channel, soRefCon, sink) == noErr && SetSpeechInfo(channel, soSpeechDoneCallBack, spoken) == noErr;
  ok = ok && SpeakCFString(channel, (__bridge CFStringRef)plain, NULL) == noErr;
  NSTimeInterval limit = NSProcessInfo.processInfo.systemUptime + 20;
  while (ok) {
    BOOL last = sink->done;
    if (!last) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.003, true);
    if (!last) usleep(1000);
    NSData *ready;
    @synchronized((__bridge id)sink->ready) {
      ready = [(__bridge NSData *)sink->ready copy];
      CFDataSetLength(sink->ready, 0);
    }
    if (ready.length > 0) piece(ready.bytes, ready.length / 4);
    if (last) break;
    if (NSProcessInfo.processInfo.systemUptime > limit) ok = NO;
    if (!wanted()) break;
  }
  StopSpeech(channel);
  DisposeSpeechChannel(channel);
  if (out) ExtAudioFileDispose(out);
  if (file) AudioFileClose(file);
  CFRelease(sink->ready);
  free(sink);
  return ok;
}
