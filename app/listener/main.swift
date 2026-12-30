// The listening helper: opens the microphone, turns speech into words on this Mac and prints them to Studio, one JSON
// line each. It also speaks Wright's answers: Studio writes the sentences to its input (`obey`), and
// "stop" ends them here, without asking anybody. Studio's main process starts it for a talk and kills it when the talk ends, so
// the microphone can't outlive the talk. It also ends itself when its input closes, which covers Studio crashing or being force-quit.
//
//   wright-listener listen <model>   opens the microphone
//   wright-listener speak            only speaks: the owner is muted (D310). It never touches the microphone
//   wright-listener check <model>    says whether it could listen; never touches the microphone
//
// It writes no file and uses no network. After each answer it leaves one line of numbers in macOS's own log, never words or sound:
//   log show --last 1h --predicate 'subsystem == "wright-listener"'
// It never asks for the microphone: Studio does that, once.
import AVFoundation
import os

signal(SIGPIPE, SIG_DFL)
let printing = NSLock()
func tell(_ said: Said) { printing.withLock { FileHandle.standardOutput.write(Data((said.line + "\n").utf8)) } }
func fail(_ why: String) -> Never { tell(.failed(why)); exit(1) }

let numbers = Logger(subsystem: "wright-listener", category: "voice")
nonisolated(unsafe) var speaker: Speaker?
nonisolated(unsafe) var talk: (listener: Listener, microphone: Microphone)?
let mouth = Mouth { v in
  tell(.voice(v))
  switch v { case .done, .cut: count(); default: break }
}
/// How evenly the answer that has just ended was said.
func count() {
  let e = mouth.lastEvenness, wait = Int(e.longestWait * 1000), bursts = talk?.listener.bursts ?? 0, restarts = talk?.microphone.restarts ?? 0, ignored = talk?.listener.ignored ?? 0
  numbers.notice("answer over: lowered \(e.lowered), paused \(e.paused), restarted \(e.restarted), cut \(e.cut); sound asked for \(e.cycles) times, late \(e.late), skipped \(e.skipped), longest wait \(wait) ms; so far in the talk: bursts of its own voice \(bursts), sounds that were nobody speaking \(ignored), device changes \(restarts)")
}
let watch = Watch()
endWhenInputCloses(mouth, watch)

let args = CommandLine.arguments
if args.count == 2, args[1] == "speak" {
  speaker = Speaker(mouth, lost: { fail("sound") })
  if speaker == nil { fail("sound") }
  tell(.ready)
  dispatchMain()
}
guard args.count == 3, ["listen", "check"].contains(args[1]) else { fail("start") }
Task {
  guard let check = FinishCheck(file: URL(fileURLWithPath: args[2])) else { fail("model") }
  guard let language = await Transcriber.language(), let words = try? await Transcriber(language) else { fail("files") }
  if args[1] == "check" { tell(.ready); exit(0) }
  guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { fail("permission") }
  let listener = Listener(words: words, check: check, mouth: mouth, watch: watch, say: tell)
  listener.stretch = { ok, why, sounded, loudest, needed in
    let because = ok ? "nothing" : why.isEmpty ? "another wait" : why.joined(separator: ", ")
    numbers.notice("time to stop: heard all \(ok), in the way: \(because, privacy: .public); most sound together \(sounded, format: .fixed(precision: 2)) s, loudest while waiting \(loudest, format: .fixed(precision: 0)) dB, counted from \(needed, format: .fixed(precision: 0)) dB")
  }
  guard let microphone = await Microphone.open(listener, mouth, lost: { fail("sound") }) else { fail("sound") }
  talk = (listener, microphone)
  numbers.notice("talk: setup \(Setup.allCases.firstIndex(of: microphone.setup) ?? -1) of 0 to 2")
  tell(.ready)
  await listener.run()
  withExtendedLifetime(microphone) { exit(1) }
}
dispatchMain()
