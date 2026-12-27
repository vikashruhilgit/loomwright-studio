// The listening helper: opens the microphone, turns speech into words on this Mac and prints them to Studio, one JSON
// line each. Studio's main process starts it for a talk and kills it when the talk ends, so the microphone can't outlive
// the talk. It also ends itself when its input closes, which covers Studio crashing or being force-quit.
//
//   wright-listener listen <model>   opens the microphone
//   wright-listener check <model>    says whether it could listen; never touches the microphone
//
// It writes no file and uses no network. It never asks for the microphone: Studio does that, once.
import AVFoundation

signal(SIGPIPE, SIG_DFL)
let printing = NSLock()
func tell(_ said: Said) { printing.withLock { FileHandle.standardOutput.write(Data((said.line + "\n").utf8)) } }
func fail(_ why: String) -> Never { tell(.failed(why)); exit(1) }

endWhenInputCloses()

let args = CommandLine.arguments
guard args.count == 3, ["listen", "check"].contains(args[1]) else { fail("start") }
Task {
  guard let check = FinishCheck(file: URL(fileURLWithPath: args[2])) else { fail("model") }
  guard let language = await Transcriber.language(), let words = try? await Transcriber(language) else { fail("files") }
  if args[1] == "check" { tell(.ready); exit(0) }
  guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { fail("permission") }
  let listener = Listener(words: words, check: check, say: tell)
  guard let microphone = await Microphone.open(listener, lost: { fail("sound") }) else { fail("sound") }
  tell(.ready)
  await listener.run()
  withExtendedLifetime(microphone) { exit(1) }
}
dispatchMain()
