// Tests of the listening helper. They never open the microphone, and play nothing aloud: speech is made in memory by the
// Mac's own voices and handed to the listener at the speed of real sound.
//
//   listener-tests <model>           rules and the finish check; needs no speech files
//   listener-tests <model> wait      waits a minute, unless its input closes: the build script closes it
//   listener-tests <model> talk      real sentences after a long quiet, and the load; needs Apple's speech files
//   listener-tests <model> edges     a pause, "stop", noise and lost sound; needs them too
import AVFoundation
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)
nonisolated(unsafe) var bad = 0
func test(_ name: String, _ ok: Bool, _ note: String = "") { print(ok ? "ok  " : "FAIL", name, note); if !ok { bad += 1 } }
func nap(_ s: Double) async { try? await Task.sleep(for: .seconds(s)) }
guard CommandLine.arguments.count > 1, let check = FinishCheck(file: URL(fileURLWithPath: CommandLine.arguments[1])) else { print("FAIL the finish check loads"); exit(1) }

if CommandLine.arguments.last == "wait" { endWhenInputCloses(); sleep(60); exit(1) }

// The finish check against the publisher's runtime (onnxruntime on smart-turn-v3.2-cpu.onnx, its shortcuts off, so the
// file as written) on made-up sounds. With its shortcuts on, that runtime differs from itself by up to 0.33.
func buzz(_ seconds: Double, _ fall: Double) -> [Float] {
  var phase = 0.0
  return (0..<Int(seconds * 16000)).map { i in
    let t = Double(i) / 16000, f = 150 + 30 * sin(5 * t) + fall * t / seconds
    phase += 2 * .pi * f / 16000
    let lo = 500 + 300 * sin(7 * t), hi = 1700 + 600 * sin(4 * t + 1)
    var x = 0.0
    for k in 1...16 { let h = Double(k); x += sin(h * phase) * (exp(-pow((h * f - lo) / 200, 2)) + 0.5 * exp(-pow((h * f - hi) / 250, 2))) }
    return Float(0.1 * max(0, sin(.pi * 4 * t)) * x)
  } + [Float](repeating: 0, count: 3200)
}
for (seconds, fall, theirs) in [(0.7, 0.0, 0.9794), (1.9, 0, 0.8498), (3.4, -70, 0.8935), (3.4, 60, 0.5295), (5.1, 60, 0.9486), (9, 60, 0.2960)] {
  let mine = Double(check.ask(buzz(seconds, fall)))
  test("the finish check agrees with its publisher", abs(mine - theirs) < 0.13 && (mine > 0.5) == (theirs > 0.5), String(format: "%.1f s: %.3f, theirs %.3f", seconds, mine, theirs))
}
test("another file is refused", FinishCheck(file: URL(fileURLWithPath: #filePath)) == nil)

// The rules of a turn.
let hum = { (n: Double) in (0..<Int(n * 16000)).map { Float(0.0005 * sin(Double($0) * 0.3)) } }
let loud = { (n: Double) in (0..<Int(n * 16000)).map { Float(0.2 * sin(Double($0) * 0.3)) } }
var h = Hearing()
h.hear(hum(1)); test("a quiet room is no turn", !h.hasTurn && h.level == 0)
h.hear(loud(0.06)); h.hear(hum(0.5)); test("a click is no turn", !h.hasTurn)
h.newTurn(); h.hear(hum(2)); h.hear(loud(1)); test("a turn begins with its sound", abs(h.began - 3.58) < 0.05, "\(h.began)"); test("sound is a turn, with a level", h.hasTurn && h.level > 0)
h.hear(hum(0.7)); test("quiet is counted", abs(h.quiet - 0.7) < 0.03, "\(h.quiet)")
test("the finish check gets 0.2 s of the last quiet", abs(h.forCheck.count - 51200) < 700, "\(h.forCheck.count)")
h.newTurn(); test("a new turn forgets the sound", !h.hasTurn && h.forCheck.isEmpty)
h.hear(loud(12)); test("at most 8 seconds are kept", h.forCheck.count == 8 * 16000)
do {
  var h = Heard()
  h.live(from: 2, to: 3, " Yeah")
  h.forget(before: 7)
  h.live(from: 2, to: 8, " Yeah Stop")
  test("live words after a long quiet show at once, without what was made up in it", h.text == "Stop", h.text)
  h.settle(from: 2, to: 8, [(" Yeah.", 3), (" Stop.", 8)])
  test("settled words from before the turn are dropped one by one", h.text == "Stop.", h.text)
  h.live(from: 8, to: 9, " And what is next")
  h.settle(from: 8, to: 9, [(" And what", 9)])
  test("words the settled text lost are kept from the live text", h.text == "Stop. And what is next", h.text)
  h.forget(before: 10)
  test("a new turn starts empty", h.text.isEmpty, h.text)
}
test("settled past the last sound is enough", Transcriber.settledEnough(settled: 13.82, lastSound: 13.7, still: 0))
test("a last word still open is not enough", !Transcriber.settledEnough(settled: 12, lastSound: 13.7, still: 0.1))
test("a line of JSON for words with quotes", Said.live("say \"hi\"\n").line == #"{"t":"live","text":"say \"hi\"\n"}"#)
test("an exception from Apple's code is a failure", (try? step { NSException(name: .genericException, reason: "raised").raise() }) == nil)

/// Hands made-up speech to a `Listener` at the speed of real sound.
final class Room: @unchecked Sendable {
  let format = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1)!
  private let lock = NSLock(), synth = AVSpeechSynthesizer(); private var queue: [Float] = [], heard: [(Double, Said)] = []
  var noise: Float = 0.0006
  func note(_ s: Said) { lock.withLock { heard.append((now(), s)) } }
  var said: [(Double, Said)] { lock.withLock { heard } }
  func play(_ x: [Float]) { lock.withLock { queue += x } }
  var playing: Bool { lock.withLock { !queue.isEmpty } }
  func live(_ l: Listener) async {
    var due = now()
    while !Task.isCancelled {
      due += 0.02
      let d = due - now()
      if d > 0 { await nap(d) } else if d < -0.5 { due = now() }
      let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 320)!
      b.frameLength = 320
      let p = b.floatChannelData![0]
      lock.withLock {
        for k in 0..<320 { p[k] = Float.random(in: -noise...noise) + (k < queue.count ? queue[k] : 0) }
        queue.removeFirst(min(320, queue.count))
      }
      l.hear(b)
    }
  }
  func voice(_ text: String) async -> [Float] {
    let u = AVSpeechUtterance(string: text)
    u.voice = AVSpeechSynthesisVoice(language: "en-IN") ?? AVSpeechSynthesisVoice(language: "en-US")
    let x: [Float] = await withCheckedContinuation { c in
      var out: [Float] = [], conv: AVAudioConverter?, ended = false
      synth.write(u) { [format] b in
        guard let p = b as? AVAudioPCMBuffer, p.frameLength > 0 else { if !ended { ended = true; c.resume(returning: out) }; return }
        if conv == nil { conv = AVAudioConverter(from: p.format, to: format) }
        let o = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(p.frameLength) * 16000 / p.format.sampleRate) + 64)!
        var given = false
        conv!.convert(to: o, error: nil) { _, s in if given { s.pointee = .noDataNow; return nil }; given = true; s.pointee = .haveData; return p }
        out += Array(UnsafeBufferPointer(start: o.floatChannelData![0], count: Int(o.frameLength)))
      }
    }
    let a = x.firstIndex { abs($0) > 0.01 } ?? 0, b = x.lastIndex { abs($0) > 0.01 } ?? 0
    return a < b ? Array(x[a...b]) : []
  }
}
func plain(_ s: String) -> String { s.lowercased().filter { $0.isLetter || $0.isNumber || $0 == " " } }
func processor() -> Double { var u = rusage(); getrusage(RUSAGE_SELF, &u); return Double(u.ru_utime.tv_sec + u.ru_stime.tv_sec) + Double(u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1e6 }

func speech(_ part: String) async {
  guard let language = await Transcriber.language(), let words = try? await Transcriber(language) else { return test("speech files are on this Mac", false) }
  let room = Room(), listener = Listener(words: words, check: check, say: room.note)
  let sound = Task { await room.live(listener) }, run = Task { await listener.run() }
  await nap(1)
  /// Plays the parts (numbers are pauses) and gives back what the listener said until `quiet` seconds after them.
  func hear(_ parts: [Any], quiet: Double = 2.5) async -> (said: [Said], turnAfter: Double, turns: [String], times: [(Double, Said)], ended: Double) {
    var x: [Float] = []
    for p in parts { if let s = p as? String { x += await room.voice(s) } else if let d = p as? Double { x += [Float](repeating: 0, count: Int(d * 16000)) } }
    let from = room.said.count, ended = now() + Double(x.count) / 16000
    room.play(x)
    while room.playing { await nap(0.02) }
    await nap(quiet)
    let times = Array(room.said.dropFirst(from)), turns = times.compactMap { if case .turn(let s) = $0.1 { s } else { nil } }
    let first = times.first { if case .turn = $0.1 { true } else { false } }
    return (times.map(\.1), (first?.0 ?? .infinity) - ended, turns, times, ended)
  }

  if part == "talk" {
  let calm = processor(), calmAt = now()
  await nap(10)
  let calmLoad = (processor() - calm) / (now() - calmAt) * 100
  let busy = processor(), busyAt = now()
  for line in ["What is running right now?", "Which one is more important?", "Tell me about the one that failed last night."] {
    let r = await hear([line])
    test("one sentence is one turn", r.turns.count == 1 && plain(r.turns.first ?? "") == plain(line), String(format: "%.2f s after the last sound: %@", r.turnAfter, r.turns.joined(separator: " | ")))
  }
  let busyLoad = (processor() - busy) / (now() - busyAt) * 100
  var u = rusage(); getrusage(RUSAGE_SELF, &u)
  print(String(format: "     load of this process: %.1f%% of one core in a quiet room, %.1f%% while someone talks; memory at most %d MB", calmLoad, busyLoad, u.ru_maxrss / 1_000_000))
  } else {
  let p = await hear(["I would like to know what is", 1.6, "waiting for me today."], quiet: 5)
  test("a pause in the middle is waited for", p.turns.count == 1 && p.said.contains(.thinking), p.turns.joined(separator: " | "))
  let s = await hear(["Stop."], quiet: 5)
  let seen = s.times.first { if case .live(let t) = $0.1 { plain(t).contains("stop") } else { false } }
  test("\"stop\" is seen while it is said", seen != nil && plain(s.turns.first ?? "") == "stop", String(format: "%.2f s after its last sound, turn %@", (seen?.0 ?? .infinity) - s.ended, s.turns.joined(separator: " | ")))
  room.noise = 0.05
  await nap(1.5)
  room.noise = 0.0006
  let n = await hear([], quiet: 6)
  test("noise is no turn", n.turns.isEmpty, "\(n.said)")
  sound.cancel()
  await nap(4)
  test("sound that stops arriving ends it", room.said.last?.1 == .failed("sound"))
  }
  sound.cancel()
  run.cancel()
  await words.end()
}

Task {
  if let part = CommandLine.arguments.last, ["talk", "edges"].contains(part) { await speech(part) }
  print(bad == 0 ? "ALL OK" : "\(bad) FAILED")
  exit(bad == 0 ? 0 : 1)
}
RunLoop.main.run()
