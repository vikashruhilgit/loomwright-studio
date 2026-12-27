#import <Foundation/Foundation.h>
/// Samples a second of everything `speakInMemory` makes.
extern const double kVoiceRate;
/// Makes `text` into sound with one of the voices `say` lists, at `wordsPerMinute`, and hands it over piece by piece as it is
/// made. Nothing is played and nothing is written to disk. Blocks until all of it is made; NO when the voice isn't here or
/// can't speak. `wanted` is asked between pieces: NO ends it early.
BOOL speakInMemory(NSString *voice, double wordsPerMinute, NSString *text, BOOL (NS_NOESCAPE ^wanted)(void), void (NS_NOESCAPE ^piece)(const float *samples, NSInteger count));
