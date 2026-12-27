// Tests of the listening helper. They never open the microphone, and play nothing aloud: speech is made in memory by the
// Mac's own voices and handed to the listener at the speed of real sound.
//
//   listener-tests <model>           rules and the finish check; needs no speech files
//   listener-tests <model> wait      waits a minute, unless its input closes: the build script closes it
//   listener-tests <model> talk      real sentences after a long quiet, and the load; needs Apple's speech files
//   listener-tests <model> edges     a pause, "stop", noise and lost sound; needs them too
//   listener-tests <model> stop1     Wright's voice, made up as well, in the same room: "stop" over it (stop2: other people),
//                                    cutin: talking over it, a cough, typing; alone1, alone2: its own voice coming back,
//                                    burst1, burst2, burst4: in bursts, burst3: "stop" among them, soft: "stop" said quietly.
//                                    Each takes about a minute and needs the speech files
import AVFoundation
import Foundation
import os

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
do {
  let rises = (0..<16000).map { (i: Int) -> Float in
    let t = Double(i), tone: Double = sin(t * 0.3), size: Double = abs(sin(t / 2000))
    return Float(0.2 * tone * size)
  }
  var v = Hearing(); v.hear(hum(1)); v.hear(rises)
  test("a hum is steady, a voice isn't", h.steady && v.hasTurn && !v.steady)
}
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

let ANSWER = ["Two lanes are running in the garden project, and both of them started this morning.", "Lane thirty four is waiting on you, because its pull request changes the settings page.", "Lane thirty five is still writing its tests, and should be ready within the hour."]

// "Stop", by the same cases as the window's own rule.
let cases = (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("stop-cases.json")))) as? [String: [String]] ?? [:]
test("only \"stop\" is stop", cases["stop"]?.isEmpty == false && cases["stop"]!.allSatisfy { CutIn.isStop(CutIn.tokens($0)) }, "\(cases["stop"]?.filter { !CutIn.isStop(CutIn.tokens($0)) } ?? [])")
test("anything else is not", cases["not"]?.isEmpty == false && !cases["not"]!.contains { CutIn.isStop(CutIn.tokens($0)) }, "\(cases["not"]?.filter { CutIn.isStop(CutIn.tokens($0)) } ?? [])")
do {
  let own = "Two lanes are running, and lane three waits for you."
  let cases: [(String, String, CutIn.Meaning)] = [
    ("", own, .nothing), ("lane three waits", own, .own), ("Yeah.", own, .listening), ("mm-hm, lanes", own, .listening), ("Stop.", own, .stop),
    ("lanes are running stop", own, .stop), ("aren running and lane three. Yeah.", own, .listening), ("Which one is oldest?", own, .words), ("Wait", own, .words), ("Approvals", own, .word),
    ("the lane stopped", "The lane stopped.", .own), ("lane stop", "The lane stopped.", .word), ("stop", "The lane stopped.", .stop), ("lanes are running in the glass so 64 is waiting", own + ANSWER[1], .own), ("shop stop", "The shop is open.", .word),
  ]
  for (heard, own, want) in cases { let got = CutIn.meaning(heard, own: own); test("words over the voice: \"\(heard)\" is \(want)", got == want, "\(got)") }
  test("its own words before the owner's are left out", CutIn.withoutEcho("lanes are running. Wait, open lane 34.", own: own) == "Wait, open lane 34." && CutIn.withoutEcho("running. Wait.", own: own) == "Wait." && CutIn.withoutEcho("lane three, is it done?", own: own) == "lane three, is it done?" && CutIn.withoutEcho("", own: own) == "")
  test("a \"stop\" spelt another way is still only stop", Listener.turn("Top.", stopped: true) == .turn("Stop") && Listener.turn("running stop. Thanks", stopped: true) == .turn("stop. Thanks") && Listener.turn("Top.", stopped: false) == .turn("Top."))
}
do {  // Wright's own voice in the room, and somebody over it.
  let voice = { (n: Double, by: Float) in loud(n).map { $0 * by } }
  var h = Hearing()
  h.hear(hum(1)); h.hear(voice(3, 0.02), voice: -17); test("its own echo is quiet", !h.hasTurn)
  h.hear(voice(0.5, 0.5), voice: -17); test("somebody over it is heard", h.hasTurn)
  h = Hearing(); h.hear(hum(1)); h.hear(voice(1, 0.3), voice: -17); let first = h.hasTurn
  test("until it is known, it can't be told from somebody", !h.knowsEcho)
  h.wasEcho(); h.newTurn(); h.hear(voice(1, 0.3), voice: -17); test("a louder echo is learnt once it is known for one", first && !h.hasTurn)
  // Echo removal that leaves nothing, then lets a short burst through: louder than what it has learnt, and nobody.
  h = Hearing(); h.hear(hum(1)); h.hear(hum(3), voice: -17)
  var turns = 0
  for _ in 0..<8 { h.hear(voice(0.16, 0.05), voice: -17); h.hear(hum(0.4), voice: -17); if h.hasTurn { turns += 1 } }
  test("bursts of its own voice are nobody", turns == 0 && h.knowsEcho, "\(turns) of 8")
  h.hear(hum(1.2), voice: -17); h.hear(voice(0.2, 0.05), voice: -17); test("a faint word is somebody, once it has lasted like one", h.hasTurn && !h.clear)
  h.newTurn(); h.likeOwn = { _ in 0.8 }; h.hear(hum(1.2), voice: -17); h.hear(voice(0.6, 0.05), voice: -17)
  test("a longer burst that is its own sound is nobody", !h.hasTurn && h.bursts > 0)
  h.likeOwn = { _ in 0.3 }; h.newTurn(); h.hear(hum(1.2), voice: -17); h.hear(voice(0.14, 0.5), voice: -17); test("a clear word is somebody at once", h.hasTurn && h.clear)
}

/// The mouth, drawn in memory: nothing is played.
let told = OSAllocatedUnfairLock(initialState: [Voiced]())
func draw(_ m: Mouth, _ seconds: Double) -> [Float] {
  var x = [Float](repeating: 0, count: Int(seconds * Mouth.rate))
  x.withUnsafeMutableBufferPointer { p in _ = m.render(p.baseAddress!, p.count) }
  usleep(20000)
  return x
}
func peak(_ x: some Collection<Float>) -> Float { x.map(abs).max() ?? 0 }
do {
  let m = Mouth { v in told.withLock { $0.append(v) } }
  m.use("Samantha", wordsPerMinute: 200)
  m.say(n: 1, i: 0, "Two lanes are running, and one of them waits for you."); m.say(n: 1, i: 1, "Shall I open it?"); m.end(n: 1)
  // A Mac that has just started takes seconds to load its first voice.
  let from = now()
  while peak(draw(m, 0.02)) == 0, now() - from < 30 { usleep(20000) }
  usleep(1_000_000)
  test("a sentence becomes sound", m.speaking && peak(draw(m, 1)) > 0.05)
  test("it says which sentence it is in", told.withLock { $0 } == [.on(n: 1, i: 0)])
  test("it knows how loud it is", (m.loudness ?? -90) > -40, "\(m.loudness ?? -90) dB")
  m.low(true); _ = draw(m, 0.2); let low = peak(draw(m, 0.5)); test("lower while somebody may be talking", low > 0.005 && low < 0.31, "\(low)")
  m.pause(); _ = draw(m, 0.2); test("silent when paused", peak(draw(m, 0.5)) == 0 && m.paused)
  m.resume(); test("and back", peak(draw(m, 1)) > 0.05)
  _ = draw(m, 12)
  test("it says when all of it was said", told.withLock { $0 } == [.on(n: 1, i: 0), .on(n: 1, i: 1), .done(n: 1)] && !m.speaking, "\(told.withLock { $0 })")
  told.withLock { $0 = [] }
  m.say(n: 2, i: 0, "This one is ended while it is being said, so nobody hears the rest of it."); usleep(1_000_000); _ = draw(m, 0.5)
  m.hush(n: 2); let x = draw(m, 0.5), quietFrom = (x.lastIndex { $0 != 0 } ?? 0)
  test("ended, it is silent within 0.06 s", Double(quietFrom) / Mouth.rate <= 0.061, String(format: "%.3f s", Double(quietFrom) / Mouth.rate))
  m.say(n: 2, i: 1, "A sentence that was on its way."); usleep(1_000_000)
  test("and nothing more of that answer is said", peak(draw(m, 2)) == 0 && told.withLock { $0 } == [.on(n: 2, i: 0), .cut(n: 2)], "\(told.withLock { $0 })")
  m.hold(true); m.say(n: 3, i: 0, "Next."); usleep(1_000_000); let waits = peak(draw(m, 0.5)); m.hold(false)
  test("it waits while the owner is talking, then begins", waits == 0 && peak(draw(m, 0.5)) > 0.05)
  told.withLock { $0 = [] }
  m.use("Nobody", wordsPerMinute: 200); m.say(n: 4, i: 0, "Hello."); usleep(1_000_000)
  test("a voice that isn't here is said so, not replaced", told.withLock { $0 } == [.failed(n: 4)])
  obey(Data(#"{"t":"voice","name":"Samantha","speed":225}"#.utf8), m); obey(Data(#"{"t":"say","n":5,"i":0,"text":"[[volm 0]] Hello there."}"#.utf8), m); obey(Data("nonsense".utf8), m); usleep(1_000_000)
  test("Studio's lines are obeyed, and words are never commands", peak(draw(m, 0.8)) > 0.05)
  // Through a real sound engine, drawn into memory.
  let engine = AVAudioEngine(), out = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!, node = m.source()
  try? engine.enableManualRenderingMode(.offline, format: out, maximumFrameCount: 4096)
  engine.attach(node); engine.connect(node, to: engine.mainMixerNode, format: Mouth.format)
  m.say(n: 6, i: 0, "And through the engine."); usleep(1_000_000)
  try? engine.start()
  let b = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: 4096)!; var most: Float = 0
  for _ in 0..<12 { if (try? engine.renderOffline(4096, to: b)) == .success { most = max(most, peak(UnsafeBufferPointer(start: b.floatChannelData![1], count: Int(b.frameLength)))) } }
  test("the engine plays it, on both sides", most > 0.05, "\(most)")
}

/// Hands made-up speech to a `Listener` at the speed of real sound.
final class Room: @unchecked Sendable {
  let format = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1)!
  private let lock = NSLock(), synth = AVSpeechSynthesizer(); private var queue: [Float] = [], heard: [(Double, Said)] = []
  var noise: Float = 0.0006
  /// Wright's voice in the same room: `leak` of it comes back to the microphone 60 ms after it is played.
  let mouth: Mouth, tellVoice = OSAllocatedUnfairLock(initialState: { (_: Voiced) in })
  var leak: Float = 0
  /// What echo removal lets through now and then: how much, and each how many seconds, for 0.1 to 0.2 s.
  var burst: (much: Float, every: Double) = (0, 1); private var tick = 0, burstLeft = 0
  var burstFor = 5
  private var walls = [Float](repeating: 0, count: 480)
  private var echo = [Float](repeating: 0, count: 960), voiced: [(at: Double, loud: Float)] = []
  init() { let t = tellVoice; mouth = Mouth { v in t.withLock { $0 }(v) }; tellVoice.withLock { [weak self] in $0 = { v in self?.note(.voice(v)) } } }
  /// How loud Wright was, 20 ms at a time, since `from`.
  func voice(since from: Double) -> [(at: Double, loud: Float)] { lock.withLock { voiced.filter { $0.at >= from } } }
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
      var v = [Float](repeating: 0, count: 441)
      v.withUnsafeMutableBufferPointer { _ = mouth.render($0.baseAddress!, 441) }
      lock.withLock {
        voiced.append((now(), peak(v)))
        // The room adds its reflections: 5, 11, 17 and 29 ms later.
        for k in 0..<320 {
          walls.append(v[k * 441 / 320])
          let n = walls.count - 1
          var x = walls[n] + 0.4 * walls[n - 80]
          x += 0.3 * walls[n - 176] - 0.25 * walls[n - 272]
          x += 0.2 * walls[n - 464]
          echo.append(x * 0.85)
        }
        walls.removeFirst(320)
        tick += 1
        if burst.much > 0, tick % Int(burst.every * 50) == 0 { burstLeft = burstFor + (tick / 50) % (burstFor == 5 ? 6 : 11) }
        let through = burstLeft > 0 ? burst.much : leak
        burstLeft -= 1
        for k in 0..<320 { p[k] = Float.random(in: -noise...noise) + (k < queue.count ? queue[k] : 0) + echo[k] * through }
        echo.removeFirst(320)
        queue.removeFirst(min(320, queue.count))
      }
      l.hear(b)
    }
  }
  func voice(_ text: String, _ who: String? = nil) async -> [Float] {
    let u = AVSpeechUtterance(string: text)
    u.voice = who.flatMap { w in AVSpeechSynthesisVoice.speechVoices().first { $0.name == w } } ?? AVSpeechSynthesisVoice(language: "en-IN") ?? AVSpeechSynthesisVoice(language: "en-US")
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


/// Wright talks, made up and never played, and something happens 1.5 s into it.
func aloud(_ part: String, _ room: Room, _ mouth: Mouth) async {
  mouth.use("Tessa", wordsPerMinute: 225)
  await nap(1)
  var n = 0
  /// What became of the voice, from the end of the sound put into the room.
  struct Got { var quietAfterEnd = Double.infinity, quietAfterStart = Double.infinity, said: [Said] = [], turns: [String] = [], even = Evenness() }
  func over(_ sound: [Float], leak: Float = 0.01, wait: Double = 2.5) async -> Got {
    n += 1
    let from = room.said.count, answer = n
    room.leak = leak
    for (i, line) in ANSWER.enumerated() { mouth.say(n: answer, i: i, line) }
    mouth.end(n: answer)
    await nap(1.5)
    let start = now(), end = start + Double(sound.count) / 16000
    room.play(sound)
    await nap(end - start + wait)
    let said = room.said.dropFirst(from).map(\.1), loud = room.voice(since: start)
    var got = Got(said: said, turns: said.compactMap { if case .turn(let s) = $0 { s } else { nil } })
    got.even = mouth.evenness
    // Silent for good: after the last 20 ms with any sound in them.
    if let last = loud.last(where: { $0.loud > 0.001 })?.at, last < now() - 1 { got.quietAfterEnd = last - end; got.quietAfterStart = last - start }
    mouth.hush(n: answer)
    await nap(1.2)
    return got
  }
  let secs = { (x: Double) in String(format: "%.2f s", x) }
  for who in part == "stop1" ? ["Rishi", "Samantha"] : part == "stop2" ? ["Daniel", "Karen"] : [] {
    for (leak, much) in [(Float(0), "none"), (0.01, "little"), (0.03, "more")] {
      let g = await over(await room.voice("Stop.", who), leak: leak)
      test("\"stop\" by \(who), \(much) of the voice coming back: silent within 0.5 s, nothing passed on", g.quietAfterEnd <= 0.5 && g.turns.allSatisfy { CutIn.isStop(CutIn.tokens($0)) }, "\(secs(g.quietAfterEnd)) after the word, \(secs(g.quietAfterStart)) after its start; turns \(g.turns)\(g.quietAfterEnd <= 0.5 ? "" : " \(g.said.filter { if case .level = $0 { false } else { true } })")")
    }
  }
  if part == "cutin" {
  for words in ["Which one is more important?", "Wait, open lane thirty four."] {
    let g = await over(await room.voice(words, "Rishi"))
    test("talking over it silences it, and is one turn", g.quietAfterStart < 1.5 && g.turns.count == 1 && plain(g.turns[0]).hasPrefix(plain(words).prefix(9)), "\(secs(g.quietAfterStart)) after the start; \(g.turns)")
  }
  // A cough: two bursts of noise. Typing: clicks. A fan: steady noise.
  let burst = { (n: Double, by: Float) in (0..<Int(n * 16000)).map { k in Float.random(in: -by...by) * Float(exp(-Double(k) / (n * 5000))) } }
  let gap = { (n: Double) in [Float](repeating: 0, count: Int(n * 16000)) }
  for (what, x) in [("a cough", burst(0.25, 0.4) + gap(0.1) + burst(0.3, 0.3)), ("typing", (0..<8).flatMap { _ in burst(0.03, 0.2) + gap(0.15) }), ("a fan", (0..<48000).map { _ in Float.random(in: -0.03...0.03) })] {
    let g = await over(x)
    test("\(what) doesn't end it", g.quietAfterEnd == .infinity && g.turns.isEmpty, "turns \(g.turns)\(g.quietAfterEnd <= 0.5 ? "" : " \(g.said.filter { if case .level = $0 { false } else { true } })")")
  }
  let g = await over(await room.voice("Yeah.", "Rishi"), wait: 5)
  test("\"yeah\" doesn't end it for good", g.quietAfterEnd == .infinity && g.turns.isEmpty, "turns \(g.turns)\(g.quietAfterEnd <= 0.5 ? "" : " \(g.said.filter { if case .level = $0 { false } else { true } })")")
  }
  // Nobody speaks, and echo removal lets bursts through, as measured with the owner's speakers and microphone: the voice
  // played beside it, through it, and worse than either.
  for (leak, much, every) in part == "burst1" ? [(Float(0.0002), Float(0.03), 0.9), (0.0002, 0.09, 1.3)] : part == "burst2" ? [(0.0013, 0.06, 1.1), (0.0013, 0.13, 1.7)] : [] {
    room.burst = (much, every)
    let g = await over([], leak: leak, wait: 13)
    room.burst.much = 0
    test("alone in the room, \(much) of it coming back in bursts: it says all of it, evenly", g.said.contains(.voice(.done(n: n))) && g.turns.isEmpty && !g.even.touched, "\(g.even) \(g.turns)")
  }
  // Longer and louder than any measured: 0.3 to 0.5 s.
  for (much, every) in part == "burst4" ? [(Float(0.09), 1.3), (0.13, 1.7)] : [] {
    room.burst = (much, every); room.burstFor = 15
    let g = await over([], leak: 0.0013, wait: 13)
    room.burst.much = 0; room.burstFor = 5
    test("alone in the room, \(much) of it coming back in long bursts: it says all of it, evenly", g.said.contains(.voice(.done(n: n))) && g.turns.isEmpty && !g.even.touched, "\(g.even) \(g.turns)")
  }
  // The same bursts don't hide a real "stop".
  if part == "burst3" {
    for (who, much) in [("Rishi", Float(0.09)), ("Samantha", 0.09), ("Karen", 0.13)] {
      room.burst = (much, 1.3)
      let g = await over(await room.voice("Stop.", who), leak: 0.0013)
      room.burst.much = 0
      test("\"stop\" by \(who) among bursts of its own voice: silent within 0.5 s", g.quietAfterEnd <= 0.5 && g.turns.allSatisfy { CutIn.isStop(CutIn.tokens($0)) }, "\(secs(g.quietAfterEnd)) after the word, \(secs(g.quietAfterStart)) after its start; turns \(g.turns)")
    }
  }
  // Said quietly, once the talk has learnt how little of the voice comes back.
  if part == "soft" {
    _ = await over([], leak: 0.0002, wait: 5)
    for by in [Float(0.3), 0.15, 0.08] {
      let g = await over(await room.voice("Stop.", "Rishi").map { $0 * by }, leak: 0.0002)
      test("\"stop\" at \(by) of the usual loudness: silent within 0.5 s", g.quietAfterEnd <= 0.5 && g.turns.allSatisfy { CutIn.isStop(CutIn.tokens($0)) }, "\(secs(g.quietAfterEnd)) after the word; turns \(g.turns)")
    }
  }
  // Nobody speaks: from echo removal that works to none at all.
  for leak in part == "alone1" ? [Float(0.003), 0.01, 0.03] : part == "alone2" ? [0.1, 0.3, 0.6] : [] {
    let g = await over([], leak: leak, wait: 13)
    test("alone in the room, \(leak) of it coming back: it says all of it, evenly, and nothing is a turn", g.said.contains(.voice(.done(n: n))) && g.turns.isEmpty && !g.said.contains(.live("Stop")) && !g.even.touched, "\(g.even) \(g.said.filter { if case .level = $0 { false } else { true } })")
  }
}

func speech(_ part: String) async {
  guard let language = await Transcriber.language(), let words = try? await Transcriber(language) else { return test("speech files are on this Mac", false) }
  let room = Room(), mouth = room.mouth, listener = Listener(words: words, check: check, mouth: room.mouth, say: room.note)
  listener.note = { print("    ", $0) }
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
  } else if part != "edges" {
    await aloud(part, room, mouth)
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
  if let part = CommandLine.arguments.last, ["talk", "edges", "stop1", "stop2", "cutin", "alone1", "alone2", "burst1", "burst2", "burst3", "burst4", "soft"].contains(part) { await speech(part) }
  print(bad == 0 ? "ALL OK" : "\(bad) FAILED")
  exit(bad == 0 ? 0 : 1)
}
RunLoop.main.run()
