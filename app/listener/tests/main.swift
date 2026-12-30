// Tests of the listening helper. They never open the microphone, and play nothing aloud: speech is made in memory by the
// Mac's own voices and handed to the listener at the speed of real sound.
//
//   listener-tests <model>           rules and the finish check; needs no speech files
//   listener-tests <model> wait      waits a minute, unless its input closes: the build script closes it
//   listener-tests <model> talk      real sentences after a long quiet, and the load; needs Apple's speech files
//   listener-tests <model> edges     a pause, "stop", noise and lost sound; needs them too
//   listener-tests <model> stop1     Wright's voice, made up as well, in the same room: "stop" over it (stop2: other people),
//                                    cutin: talking over it, a cough, typing; alone1, alone2: its own voice coming back,
//                                    burst1, burst2, burst4: in bursts, burst3: "stop" among them, soft: "stop" said quietly, line: "Let me check." before an answer.
//                                    Each takes about a minute and needs the speech files
//   listener-tests <model> others1   a baby, chewing, a cough, music (others2: over Wright's voice): nobody's words.
//                                    others3, others4: the same for a kitchen, a dog, a doorbell and other things.
//                                    others5: other people and a TV, near and far: what is sent, with no right or wrong
//   listener-tests <model> beside1   the owner's words with a baby beside them (beside2: short ones, and "stop"; beside3: over an answer;
//                                    beside4: a question beside each of the other sounds)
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
    ("lanes are running stop", own, .stop), ("aren running and lane three. Yeah.", own, .listening), ("Which one is oldest?", own, .words), ("Wait", own, .words), ("Mute.", own, .words), ("Approvals", own, .word),
    ("the lane stopped", "The lane stopped.", .own), ("lane stop", "The lane stopped.", .word), ("stop", "The lane stopped.", .stop), ("lanes are running in the glass so 64 is waiting", own + ANSWER[1], .own), ("shop stop", "The shop is open.", .word),
  ]
  for (heard, own, want) in cases { let got = CutIn.meaning(heard, own: own); test("words over the voice: \"\(heard)\" is \(want)", got == want, "\(got)") }
  test("its own words before the owner's are left out", CutIn.withoutEcho("lanes are running. Wait, open lane 34.", own: own) == "Wait, open lane 34." && CutIn.withoutEcho("running. Wait.", own: own) == "Wait." && CutIn.withoutEcho("lane three, is it done?", own: own) == "lane three, is it done?" && CutIn.withoutEcho("", own: own) == "")
  test("a \"stop\" spelt another way is still only stop", Listener.turn("Top.", stopped: true) == .turn("Stop") && Listener.turn("running stop. Thanks", stopped: true) == .turn("stop. Thanks") && Listener.turn("Top.", stopped: false) == .turn("Top."))
}
do {  // A muted talk (D310): the voice plays, and macOS says that this process has no microphone open. Nothing is said, so it is silent.
  func mine(_ what: AudioObjectPropertySelector) -> Bool? {
    var at = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var pid = getpid(), me = AudioObjectID(kAudioObjectUnknown), size = UInt32(MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &at, UInt32(MemoryLayout<pid_t>.size), &pid, &size, &me) == noErr, me != kAudioObjectUnknown else { return nil }
    var on: UInt32 = 0
    size = UInt32(MemoryLayout<UInt32>.size)
    at.mSelector = what
    return AudioObjectGetPropertyData(me, &at, 0, nil, &size, &on) == noErr ? on != 0 : nil
  }
  if let speaker = Speaker(Mouth { _ in }, lost: {}) {
    var plays = false
    for _ in 0..<40 where !plays { usleep(50_000); plays = mine(kAudioProcessPropertyIsRunningOutput) == true }
    let hears = mine(kAudioProcessPropertyIsRunningInput)
    withExtendedLifetime(speaker) { test("the voice of a muted talk plays, and opens no microphone", plays && hears == false, "plays \(plays), hears \(String(describing: hears))") }
  } else { print("     no sound output here, so the voice of a muted talk wasn't checked") }
}
do {  // One sound again and again is nobody's sentence. Short answers and what people do repeat are.
  let nobody = ["yum yum yum", "Yum, yum, yum, yum.", "Black, black, black, black, black, black.", "ba da ba da", "Bababa", "um", "Uh, um.", "Hmm.", "ha ha ha", "ha..", "Oh, haha."]
  let somebody = ["Stop.", "Stop stop stop", "Yes.", "No.", "No no no", "yes yes yes", "wait wait wait", "Okay.", "mm-hm", "uh-huh", "two two two", "34 34 34", "Mama", "Go ahead", "um, open lane 34", "very very very important", "What is it?", "Bananas", ""]
  let wrong = nobody.filter { !CutIn.isBabble(CutIn.tokens($0)) } + somebody.filter { CutIn.isBabble(CutIn.tokens($0)) }
  test("babble is told from short answers", wrong.isEmpty, "\(wrong)")
  test("much softer than before is faint, and the first turn never is", Listener.isFaint(-45, before: [-20, -24, -22]) && !Listener.isFaint(-33, before: [-20, -24, -22]) && !Listener.isFaint(-60, before: []))
  test("what goes with a turn, as a line", Said.about(faint: false, noise: true).line == #"{"faint":false,"noise":true,"t":"about"}"#, Said.about(faint: false, noise: true).line)
  test("babble is no turn, and no words over the voice", Listener.turn("Yum yum yum.", stopped: false) == .noise && Listener.turn("Yes.", stopped: false) == .turn("Yes.") && CutIn.meaning("yum yum yum", own: "Two lanes are running.") == .nothing)
}
do {  // Whether everything in a stretch was heard: it began at 0, and the question comes at 5 s.
  func watch(_ seconds: Double) -> Watch { let w = Watch(); w.begin(1, at: 0); w.sound(seconds); w.ask(1, at: 5); return w }
  test("a quiet room was heard", { let w = watch(5.3); return w.due(at: 5.3) && w.answer() == .watched(1, ok: true) }() && Said.watched(1, ok: true).line == #"{"n":1,"ok":true,"t":"watched"}"#)
  test("there is no answer before the sound from then is here", !watch(5.1).due(at: 5.1) && !watch(5).due(at: 5.3))
  test("a fifth of a second that is missing is a no", { let w = watch(5.5); return !w.due(at: 5.7) && w.due(at: 6.1) && w.answer() == .watched(1, ok: false) }())
  test("a word nobody was told is a no", { let w = watch(5.3); w.unsure(.word); return w.due(at: 5) && w.answer() == .watched(1, ok: false) }())
  test("a stretch it never began is a no, and one question has one answer", { let w = watch(5.3); w.ask(2, at: 5); return w.due(at: 5) && w.answer() == .watched(2, ok: false) && w.answer() == nil }())
}
do {  // All sound is measured while Studio waits for a "no", without the reader or the classifier.
  let quiet = [Float](repeating: 0.0002, count: 8000), word = Array(buzz(0.18, 0).prefix(2880))
  /// Studio's own tone, as loud as `echo` dB leave of it, in a room that goes on for a while.
  func tone(_ echo: Float) -> [Float] {
    var x = stride(from: 0.0, to: Double(Mouth.tone.count - 1), by: Mouth.rate / 16000).map { Mouth.tone[Int($0)] * pow(10, echo / 20) } + [Float](repeating: 0, count: 2400)
    for (late, much) in [(160, Float(0.5)), (590, 0.3), (1130, 0.2)] { for k in (late..<x.count).reversed() { x[k] += much * x[k - late] } }
    return x.map { $0 + 0.0002 }
  }
  func sounded(_ then: (inout Hearing) -> Void) -> Bool {
    var h = Hearing(); h.hear(quiet); h.hear(buzz(0.6, 0)); h.passedOn(["phrase"], turn: false); h.hear(quiet); h.watch(); then(&h); h.hear(quiet); return h.somethingSounded
  }
  func over(_ a: [Float], _ b: [Float], at: Int) -> [Float] { var x = a + [Float](repeating: 0, count: max(0, at + b.count - a.count)); for k in b.indices { x[at + k] += b[k] }; return x }
  let levels: [Float] = [1, 0.3, 0.1, 0.05], echoes: [Float] = [-60, -30, -15, -6, 0]
  test("a short word is noticed in the phrase's own turn", levels.allSatisfy { l in sounded { $0.hear(word.map { $0 * l }) } })
  test("and after that turn and another one ended", levels.allSatisfy { l in sounded { $0.newTurn(); $0.hear(quiet + quiet); $0.newTurn(); $0.hear(quiet + quiet + quiet + word.map { $0 * l }) } })
  let missed = levels.flatMap { l in echoes.flatMap { e in [0, 400, 1280, 2400].filter { at in !sounded { $0.hear(over(tone(e), word.map { $0 * l }, at: at), ringing: true) } }.map { "\(l) at \($0), echo \(e)" } } }
  test("and when it begins during the tone, however loud the tone comes back", missed.isEmpty, missed.joined(separator: "; "))
  // As loud as it was played it counts, and the card stays: that is the safe side.
  let taken = echoes.filter { e in e < 0 && sounded { $0.hear(tone(e), ringing: true) } }
  test("quiet and the tone itself are nothing", !sounded { _ in } && taken.isEmpty, "\(taken)")
  let click = [Float](repeating: 0.1, count: 640) + [Float](repeating: 0.0002, count: 1600)
  test("nor are two clicks", !sounded { $0.hear(click + click) })
  // As echo removal can leave a word: no piece of it is as long as one. Many clicks close together are the same to it.
  test("a word in pieces is noticed", levels.allSatisfy { l in sounded { $0.hear((click + click + click).map { $0 * l }) } })
  // A word that begins as the reader is asked to settle the phrase can be lost to it, and Studio begins to wait only after it.
  func still(_ seconds: Double) -> [Float] { [Float](repeating: 0.0002, count: Int(seconds * 16000)) }
  /// `over`: the phrase was passed on as a turn before `then`, or else as live words only.
  func before(over: Bool = false, _ then: (inout Hearing) -> Void) -> Bool {
    var h = Hearing(); h.hear(quiet); h.hear(said + still(0.2)); h.passedOn(["phrase"], turn: false)
    if over { h.hear(still(0.52)); h.passedOn(["phrase"], turn: true); h.newTurn() }
    then(&h); h.watch(); h.hear(quiet + quiet); return h.somethingSounded
  }
  let rest = still(0.72), said = Array(buzz(0.2, 0).prefix(3200) + buzz(0.2, 0).prefix(3200) + buzz(0.2, 0).prefix(3200))
  let all = { (what: (Float) -> Bool) in levels.allSatisfy(what) }
  test("a word between the phrase and the wait is noticed", all { l in before { $0.hear(rest + word.map { $0 * l } + rest) } })
  test("also with a click after it, or before", before { $0.hear(rest + word + rest + click) } && before { $0.hear(still(0.45) + click + still(0.35) + word + still(0.44)) })
  test("also in pieces", before { $0.hear(rest + click + click + click + rest) })
  test("also when the phrase's turn ended as it began", before { h in h.hear(rest + word.prefix(1280)); h.passedOn(["phrase"], turn: true); h.newTurn(); h.hear(Array(word.dropFirst(1280))) })
  test("also when that turn went on for it, and its words lack it", before { h in h.hear(rest + word + rest); h.passedOn(["phrase"], turn: true); h.newTurn() })
  test("also when it was over long before the wait", all { l in before(over: true) { $0.hear(word.map { $0 * l } + still(1.5)) } } && before(over: true) { h in h.hear(word + rest); h.newTurn(); h.hear(rest) })
  test("also behind another sound", before { $0.hear(still(0.2) + word.prefix(1600) + still(0.45) + word + rest) } && before { $0.hear(still(0.1) + buzz(0.2, 0).prefix(3200) + buzz(0.2, 0).prefix(3200) + still(0.2) + word + quiet) })
  test("the phrase itself is not such a word, nor with a pause in it", !before { $0.hear(rest) } && !before(over: true) { $0.hear(quiet) } && !before { h in h.hear(still(0.3) + said + still(0.2)); h.passedOn(["phrase", "more"], turn: false); h.hear(rest) })
  test("nor when its last word is written only once it is over", !before { h in h.hear(still(0.1) + said + rest); h.passedOn(["phrase", "more"], turn: true); h.newTurn(); h.hear(quiet) })
  test("nor a click after it", !before { $0.hear(quiet + click + quiet) } && !before(over: true) { $0.hear(click + quiet) })
  test("nor is what was said before the phrase", !before { h in h.hear(rest + word.prefix(1280)); h.passedOn(["phrase"], turn: true); h.newTurn(); h.hear(Array(word.dropFirst(1280)) + rest); h.newTurn(); h.hear(still(1.2) + said); h.passedOn(["phrase"], turn: false); h.hear(rest) })
  test("a wait has its own number, so the last one's sound isn't its", { var h = Hearing(); h.hear(quiet); h.watch(1); h.hear(word + rest); let first = h.somethingSounded && h.wait == 1; h.newTurn(); h.hear(rest + said); h.passedOn(["phrase"], turn: false); h.hear(rest); h.watch(2); return first && !h.somethingSounded && h.wait == 2 }())
}
do {  // Studio's own sentence while the owner can stop an email: it is nobody, and what is said over it is somebody.
  let sentence = "I heard your approval. After the tone, say no to stop it."
  let own = ["", "I heard your approval.", "stop it.", "say no", "after the tone say no to stop it", "approval", "heard your a proval after the tone", "I heard your approval after the tone say no to stop it"]
  let theirs = ["No.", "Stop.", "no no", "stop stop", "Wait", "Don't send it", "after the tone no", "I heard your approval no wait after the tone", "tone stop", "um", "purple garden window"]
  let wrong = own.filter { !CutIn.isAside($0, sentence) } + theirs.filter { CutIn.isAside($0, sentence) }
  test("its words are told from a no or a stop", wrong.isEmpty, "\(wrong)")
  let stray = ["to...", "you", "to the", "after the tomb", "brood say no", "I heard you were people after the turn, say no to"].filter { !CutIn.isStray($0, sentence) || CutIn.isStray($0, "") } + ["no", "stop", "wait", "no tone", "don't", "send it later", "val return stop", "Google no", "Cancel your approval", "Never say it", "I say cancel it", "to the tomb", "I heard no after", "never mind", "leave it", "hang on", "nah"].filter { CutIn.isStray($0, sentence) } + ["stop it", "say no"].filter { !CutIn.isStray($0, sentence) || CutIn.isStray($0, sentence, over: true) } + ["I after to", "tone say no to stop it"].filter { !CutIn.isStray($0, sentence, over: true) }
  test("what the reader makes of the little that comes back is nothing", stray.isEmpty, "\(stray)")
  test("without it every word is somebody's", CutIn.isAside("", "") && !CutIn.isAside("tone", "") && !CutIn.isAside("stop it", ""))
  func sounded(own: Float, _ x: [Float], after: [Float] = []) -> Bool {
    var h = Hearing(); h.likeOwn = { _ in own }
    h.hear(hum(1)); h.watch(); h.hear(hum(0.5), voice: -17); h.hear(x, voice: -17); h.hear(after + hum(0.5)); return h.somethingSounded
  }
  // In its first moment a burst isn't known as the sentence yet. A word is still none a moment later.
  func judged(_ others: Int) -> Bool {
    var h = Hearing(), k = 0; let after = OSAllocatedUnfairLock(initialState: 0)
    h.likeOwn = { _ in 0 }; h.likeOwnSmooth = { _ in after.withLock { $0 += 1; return $0 > others ? 0.8 : 0.1 } }
    h.hear(hum(1)); h.watch(); h.hear(hum(0.5), voice: -17)
    while k < 15 { h.hear(loud(0.02).map { $0 * 0.1 }, voice: -17); k += 1 }
    h.hear(hum(0.5)); return h.somethingSounded
  }
  test("a burst that is known a moment later is its own, a word isn't", !judged(2) && judged(5), "\(judged(2)) \(judged(5))")
  // The sentence goes on after a word or keys that aren't its own, and doesn't take them with it.
  func followed(_ parts: [(own: Bool, seconds: Double)]) -> Bool {
    var h = Hearing(); let own = OSAllocatedUnfairLock(initialState: false)
    h.likeOwn = { _ in own.withLock { $0 } ? 0.8 : 0.1 }
    h.hear(hum(1)); h.watch(); h.hear(hum(0.5), voice: -17)
    for p in parts { own.withLock { $0 = p.own }; h.hear(p.seconds < 0 ? hum(-p.seconds) : loud(p.seconds).map { $0 * 0.1 }, voice: -17) }
    h.hear(hum(0.5)); return h.somethingSounded
  }
  test("a short word before a burst of it counts with what follows", followed([(false, 0.1), (false, -0.3), (true, 0.2), (true, -0.2), (false, 0.04)]) && !followed([(false, 0.04), (false, -0.3), (true, 0.2)]))
  test("a word that it goes on after at once counts", followed([(false, 0.2), (true, 0.3)]))
  test("so do keys between its bursts", followed((0..<4).flatMap { _ in [(false, 0.04), (false, -0.1), (true, 0.14), (true, -0.1)] }))
  let word = Array(buzz(0.18, 0).prefix(2880)), click = [Float](repeating: 0.1, count: 640) + hum(0.1), levels: [Float] = [1, 0.3, 0.1, 0.05]
  test("what comes back of it is nothing, however loud", levels.allSatisfy { l in !sounded(own: 0.6, (word + hum(0.1) + word).map { $0 * l }) })
  test("a word over it is noticed, however soft beside the voice", levels.allSatisfy { l in sounded(own: 0.2, word.map { $0 * l }) })
  test("so is typing, and one click isn't", sounded(own: 0.1, click + click + click) && !sounded(own: 0.1, click))
  test("and a word that goes on after it", sounded(own: 0.2, Array(word.prefix(1280)), after: Array(word.dropFirst(1280))))
  test("its own sound doesn't hide a word that comes later", sounded(own: 0.6, word, after: word))
  // Where Studio's voice comes back as loud as the owner, a no under it could be lost, so it isn't said there.
  let got = OSAllocatedUnfairLock(initialState: [Voiced]()), m = Mouth { v in got.withLock { $0.append(v) } }, w = Watch()
  let say = { (n: Int) in obey(Data("{\"t\":\"say\",\"n\":\(n),\"i\":0,\"text\":\"Yes.\"}".utf8), m, w) }
  w.echo(tooLoud: true); let before = w.drowned; w.begin(1); let during = w.drowned; say(4); w.ask(1); let asked = w.drowned; usleep(50_000)
  test("where a no would drown it isn't said, only while Studio waits", !before && during && !asked && got.withLock { $0 } == [.failed(n: 4)] && !m.speaking, "\(got.withLock { $0 })")
  got.withLock { $0 = [] }; m.ring(n: 5); _ = draw(m, 0.5); usleep(50_000)
  test("and the tone still sounds", got.withLock { $0 } == [.on(n: 5, i: 0), .done(n: 5)], "\(got.withLock { $0 })")
  var h = Hearing(); h.hear(hum(1)); h.hear(hum(3), voice: -17); let quiet = h.echo
  h = Hearing(); h.hear(hum(1)); for _ in 0..<12 { h.hear(loud(0.1).map { $0 * 0.05 }, voice: -17); h.hear(hum(0.4), voice: -17) }
  test("bursts of it don't make it loud", quiet < -60 && h.echo < -60, "\(quiet) \(h.echo)")
  h.hear(loud(1).map { $0 * 0.5 }, voice: -17); h.wasEcho(); test("nor does one that was taken for somebody", h.echo < -60, "\(h.echo)")
  h.hear(loud(3).map { $0 * 0.5 }, voice: -17); test("but a voice that comes back whole does", h.echo > -35, "\(h.echo)")
  // The tone comes when the voice is out of the room, so a soft word on it is measured by itself.
  let v = Mouth { _ in }; v.use("Samantha", wordsPerMinute: 200); v.say(n: 1, i: 0, "Yes."); v.end(n: 1)
  var clean = true, rang = false; let t0 = now()
  while now() - t0 < 12, !rang { _ = draw(v, 0.01); if !v.speaking, v.answer == 1 { v.ring(n: 2) }; if v.ringing { rang = true; clean = v.loudness == nil }; usleep(10_000) }
  let p = Mouth { _ in }; p.ring(n: 1); p.pause(); let tone = draw(p, 0.4)
  test("nobody's voice softens it or makes it wait", (tone.map(abs).max() ?? 0) > 0.07, "\(tone.map(abs).max() ?? 0)")
  test("the tone waits until the voice is out of the room", rang && clean, "rang \(rang)")
}
do {  // The tone: it is played though somebody speaks, and isn't taken for the voice.
  let got = OSAllocatedUnfairLock(initialState: [Voiced]()), m = Mouth { v in got.withLock { $0.append(v) } }
  m.hold(true); m.ring(n: 3)
  let x = draw(m, 0.5); usleep(50_000)
  test("the tone is short and soft, comes at once, and is no voice", peak(x) > 0.05 && peak(x) < 0.1 && peak(x[Int(0.2 * Mouth.rate)...]) == 0 && m.loudness == nil && got.withLock { $0 } == [.on(n: 3, i: 0), .done(n: 3)], "\(got.withLock { $0 })")
}
do {  // When somebody spoke, from the classifier's looks: 0.1 s apart, at the last 0.5 s and the last second.
  var l = SpeechSense.Looks()
  func look(_ from: Int, _ to: Int, _ speech: Double, long: Double, baby: Double = 0) { for k in from..<to { l.long(Double(k) / 10, speech: long); l.short(Double(k) / 10, speech: speech, baby: baby) } }
  look(0, 50, 0.54, long: 0.27); test("a baby that sounds a little like speech is nobody", l.speech(since: 0).looks == 0 && l.run == 0)
  look(50, 60, 0.6, long: 0.35, baby: 0.7); test("nor is one the classifier calls a baby", l.speech(since: 0).looks == 0 && l.run == 0)
  look(60, 80, 0.9, long: 0.8); let one = l.speech(since: 0)
  test("somebody beside it is known, and since when", one.looks >= 2 && one.from > 4.5 && one.from < 6 && l.run >= 2, "\(one)")
  look(80, 120, 0.3, long: 0.1); let over = l.speech(since: 0)
  test("and until when, though the baby goes on", abs(over.to - 7.65) < 0.2 && l.run == 0, "\(over)")
  test("words are theirs only from their time", l.near(7, 7) && !l.near(3, 3) && !l.near(10, 10) && l.near(3, 10))
  test("a turn that begins after them has nobody in it", l.speech(since: 8.4).looks == 0)
  test("a classifier that says nothing is known for it", !l.deaf(at: 12.5) && l.deaf(at: 14))
  var h = Heard()
  h.settle(from: 1, to: 9, [("Black,", 2), (" black.", 3), (" What", 6.5), (" is", 6.8), (" running?", 7.4), (" Blah,", 9)]); h.live(from: 10, to: 11, " blah")
  test("a baby's words before and after are left out", h.text(where: l.near) == "What is running?", h.text(where: l.near))
  var late = Heard(); late.settle(from: 5, to: 10, [("last", 7.5), (" night.", 9)], starts: [7.1, 7.5])
  var when = Heard(); let never = when.began; when.settle(from: 5, to: 8, [(" to", 6), (" the", 7)], starts: [5.5, 6.5]); let first = when.began; when.forget(before: 6.2); let rest = when.began; when.forget(before: 9); when.live(from: 10, to: 11, "no")
  test("when the first word began", never == nil && first == 5.5 && rest == 6.5 && when.began == 10, "\(first ?? -1) \(rest ?? -1) \(when.began ?? -1)")
  test("the last word stays, though its end is well into the quiet", late.text(where: l.near) == "last night.", late.text(where: l.near))
  test("leaving words out never makes a plain yes", Listener.theirs("Yes.", of: "Yes. but wait") == "Yes. but wait" && Listener.theirs("go ahead", of: "don't go ahead") == "don't go ahead" && Listener.theirs("Do it.", of: "blah Do it.") == "blah Do it." && Listener.theirs("What is running?", of: "blah What is running?") == "What is running?")
  test("a word whose time is off is not lost", Listener.theirs("", of: "Stop.") == "Stop.")
  test("a sound that has only begun may be somebody", !SpeechSense.isGone(at: 3.8, last: 2.6, since: 3.7) && SpeechSense.isGone(at: 4.4, last: 2.6, since: 3.7) && !SpeechSense.isGone(at: 3.7, last: 2.6, since: 1))
  let quiet = { (n: Double) in [Float](repeating: 0, count: Int(n * 16000)) }
  var s = Hearing(); s.hear(quiet(1) + loud(0.5) + quiet(0.5) + loud(0.3) + quiet(0.2) + loud(0.2))
  test("a sound begins anew after a quiet", abs(s.since - 2) < 0.05, "\(s.since)")
  var v = Hearing(); v.hear(loud(8))
  test("the finish check gets only their part", abs(v.forCheck(from: 2, to: 5).count - 51200) < 700, "\(v.forCheck(from: 2, to: 5).count)")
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
  m.end(n: 3); _ = draw(m, 3); m.say(n: 4, i: 0, "The answer.")
  test("what it said just before is still its own", m.words == "Next. The answer.", m.words)
  // That answer is over before the next check, so nothing of it can come late.
  usleep(1_000_000); _ = draw(m, 0.5); m.hush(n: 4); _ = draw(m, 0.5); told.withLock { $0 = [] }
  m.use("Nobody", wordsPerMinute: 200); m.say(n: 5, i: 0, "Hello."); usleep(1_000_000)
  test("a voice that isn't here is said so, not replaced", told.withLock { $0 } == [.failed(n: 5)], "\(told.withLock { $0 })")
  obey(Data(#"{"t":"voice","name":"Samantha","speed":225}"#.utf8), m); obey(Data(#"{"t":"say","n":6,"i":0,"text":"[[volm 0]] Hello there."}"#.utf8), m); obey(Data("nonsense".utf8), m)
  // A Mac can need longer than a second to load a voice again. Silence, which the command asks for, is no sound however long.
  let asked = now(); var loudest: Float = 0
  while loudest <= 0.05, now() - asked < 30 { usleep(20_000); loudest = max(loudest, peak(draw(m, 0.05))) }
  test("Studio's lines are obeyed, and words are never commands", loudest > 0.05, String(format: "%.2f after %.1f s", loudest, now() - asked))
  // Through a real sound engine, drawn into memory.
  let engine = AVAudioEngine(), out = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!, node = m.source()
  try? engine.enableManualRenderingMode(.offline, format: out, maximumFrameCount: 4096)
  engine.attach(node); engine.connect(node, to: engine.mainMixerNode, format: Mouth.format)
  m.say(n: 7, i: 0, "And through the engine."); usleep(1_000_000)
  try? engine.start()
  let b = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: 4096)!; var most: Float = 0
  for _ in 0..<12 { if (try? engine.renderOffline(4096, to: b)) == .success { most = max(most, peak(UnsafeBufferPointer(start: b.floatChannelData![1], count: Int(b.frameLength)))) } }
  test("the engine plays it, on both sides", most > 0.05, "\(most)")
}

/// What makes `x` as loud as somebody speaking, its quiet parts left out.
func asLoudAsSpeech(_ x: [Float]) -> Float {
  let some = x.filter { abs($0) > 0.01 }, power: Float = some.reduce(0) { $0 + $1 * $1 }, mean: Float = power / Float(some.count)
  return 0.08 / mean.squareRoot()
}

/// Sounds that are nobody speaking. The baby is made up, always the same; macOS's classifier takes its cry for a baby's.
///
/// Sums are in small steps with their types written out: GitHub's older compiler gives up on a long one.
struct Baby {
  private var seed: UInt64 = 7
  mutating func any(_ from: Double, _ to: Double) -> Double {
    seed = seed &* 6364136223846793005 &+ 1442695040888963407
    return from + (to - from) * Double(seed >> 40) / Double(1 << 24)
  }
  /// One sound of a voice: its pitch, the places in its spectrum that are loud (where, how wide, how much) and its loudness, over time 0 to 1.
  private mutating func sound(_ seconds: Double, _ pitch: (Double) -> Double, _ loudAt: (Double) -> [(Double, Double, Double)], _ size: (Double) -> Double) -> [Float] {
    var turn = 0.0
    let n = Int(seconds * 16000)
    return (0..<n).map { i in
      let t = Double(i) / Double(n), f = pitch(t), at = loudAt(t)
      turn += 2 * .pi * f / 16000
      var x = 0.08 * any(-1, 1), k = 1.0
      while k * f < 7800 {
        var loud = 0.0
        for (middle, width, much) in at {
          let off: Double = (k * f - middle) / width
          loud += much * exp(-pow(off, 2))
        }
        let wave: Double = sin(k * turn) * (0.02 + loud)
        x += wave / pow(k, 0.3)
        k += 1
      }
      return Float(x * size(t))
    }
  }
  private static func still(_ s: Double) -> [Float] { [Float](repeating: 0, count: Int(s * 16000)) }
  /// As loud as somebody speaking.
  private static func even(_ x: [Float], _ seconds: Double) -> [Float] {
    let part = x.prefix(Int(seconds * 16000)), by = asLoudAsSpeech(Array(part))
    return part.map { min(1, max(-1, $0 * by)) }
  }
  mutating func cries(_ seconds: Double) -> [Float] {
    var x: [Float] = []
    while Double(x.count) < seconds * 16000 {
      let up = any(-20, 20)
      func pitch(_ t: Double) -> Double {
        let rise: Double = 0.8 + 0.45 * sin(.pi * pow(t, 0.7)), shake: Double = 1 + 0.02 * sin(38 * t)
        return 430 * rise * shake + up
      }
      func loudAt(_ t: Double) -> [(Double, Double, Double)] {
        let first: Double = 1150 + 150 * sin(.pi * t)
        return [(first, 350, 1), (3300, 600, 0.6), (5200, 700, 0.3)]
      }
      x += sound(any(0.7, 1.3), pitch, loudAt, { min(1, $0 / 0.08, (1 - $0) / 0.15) })
      x += Self.still(any(0.25, 0.35))
    }
    return Self.even(x, seconds)
  }
  /// "Ba ba ba".
  mutating func babbles(_ seconds: Double) -> [Float] {
    var x: [Float] = []
    while Double(x.count) < seconds * 16000 {
      for _ in 0..<Int(any(3, 7)) {
        let up = any(-0.08, 0.08)
        func pitch(_ t: Double) -> Double {
          let bend: Double = 1 + 0.15 * sin(.pi * t) + up
          return 330 * bend
        }
        func loudAt(_ t: Double) -> [(Double, Double, Double)] {
          let open: Double = min(1, t / 0.25), first: Double = 400 + 750 * open, second: Double = 1700 + 500 * open
          return [(first, 250, 1), (second, 350, 0.6), (4200, 600, 0.2)]
        }
        x += sound(any(0.18, 0.3), pitch, loudAt, { min(1, $0 / 0.15, (1 - $0) / 0.3) })
        x += Self.still(0.05)
      }
      x += Self.still(any(0.3, 0.7))
    }
    return Self.even(x, seconds)
  }
  mutating func coos(_ seconds: Double) -> [Float] {
    var x: [Float] = []
    while Double(x.count) < seconds * 16000 {
      x += sound(any(0.5, 1.1), { 380 * (1 + 0.25 * sin(.pi * $0)) }, { _ in [(500, 200, 1), (1300, 300, 0.5), (3800, 500, 0.1)] }, { pow(sin(.pi * $0), 0.6) })
      x += Self.still(any(0.3, 0.8))
    }
    return Self.even(x, seconds)
  }
  mutating func chews(_ seconds: Double) -> [Float] {
    var x: [Float] = []
    while Double(x.count) < seconds * 16000 {
      let n = Int(any(0.04, 0.1) * 16000)
      for i in 0..<n {
        let hiss: Double = any(-1, 1), fade: Double = exp(-4 * Double(i) / Double(n))
        x.append(Float(hiss * fade))
      }
      x += Self.still(any(0.2, 0.4))
    }
    return Self.even(x, seconds)
  }
  mutating func laughs(_ seconds: Double) -> [Float] {
    var x: [Float] = []
    while Double(x.count) < seconds * 16000 {
      for k in 0..<Int(any(4, 8)) {
        let high = 290 - 12 * Double(k)
        x += sound(any(0.1, 0.14), { high * (1.1 - 0.2 * $0) }, { _ in [(750, 250, 1), (1250, 300, 0.7), (2700, 500, 0.3)] }, { pow(sin(.pi * $0), 0.7) })
        for i in 0..<1300 {  // the breath between
          let hiss: Double = any(-0.25, 0.25), size: Double = sin(.pi * Double(i) / 1300)
          x.append(Float(hiss * size))
        }
      }
      x += Self.still(any(0.4, 0.9))
    }
    return Self.even(x, seconds)
  }
  mutating func sneezes(_ seconds: Double) -> [Float] {
    var x: [Float] = []
    while Double(x.count) < seconds * 16000 {
      x += sound(0.35, { 200 + 120 * $0 }, { _ in [(700, 250, 1), (1200, 300, 0.6)] }, { 0.4 * $0 })
      x += Self.still(0.12)
      for i in 0..<4800 {
        let hiss: Double = any(-1.5, 1.5), rise: Double = min(1, Double(i) / 200), fade: Double = exp(-Double(i) / 1500)
        x.append(Float(hiss * rise * fade))
      }
      x += Self.still(any(1, 1.6))
    }
    return Self.even(x, seconds)
  }
  /// Things that are struck: each hit is a few tones that die away, and a click.
  private mutating func hits(_ seconds: Double, _ tones: ClosedRange<Double>, _ lasts: Double, _ click: Double, _ wait: (Double, Double), of group: Int = 1) -> [Float] {
    var x = Self.still(seconds + 2), at = 0.1
    while at < seconds {
      for _ in 0..<group {
        var ring: [(tone: Double, much: Double)] = []
        for _ in 0..<4 {
          let tone: Double = any(tones.lowerBound, tones.upperBound), much: Double = any(0.3, 1)
          ring.append((tone, much))
        }
        let from = Int(at * 16000)
        for i in 0..<Int(lasts * 5 * 16000) where from + i < x.count {
          let t = Double(i) / 16000
          var sum = 0.0
          for r in ring { sum += r.much * sin(2 * .pi * r.tone * t) }
          let rings: Double = sum * exp(-t / lasts), clicks: Double = click * any(-1, 1) * exp(-t / 0.004)
          x[from + i] += Float(rings + clicks)
        }
        at += any(0.15, 0.22)
      }
      at += any(wait.0, wait.1)
    }
    return Self.even(x, seconds)
  }
  /// Plates and cutlery, with a tap running.
  mutating func cooks(_ seconds: Double) -> [Float] {
    let plates = hits(seconds, 1800...6500, 0.09, 1, (0.1, 0.5)), tap = blows(seconds, 0.2)
    return zip(plates, tap).map { (a: Float, b: Float) -> Float in a + 0.3 * b }
  }
  mutating func types(_ seconds: Double) -> [Float] { hits(seconds, 900...3500, 0.006, 2, (0, 0.1)) }
  mutating func knocks(_ seconds: Double) -> [Float] { hits(seconds, 90...420, 0.045, 1, (0.8, 1.4), of: 3) }
  /// A fan or air conditioning, with a hum; `soft` is how much of the hiss is taken away.
  mutating func blows(_ seconds: Double, _ soft: Double) -> [Float] {
    var last = 0.0, x: [Float] = []
    for i in 0..<Int(seconds * 16000) {
      let hiss: Double = any(-1, 1), turn: Double = 2 * .pi * 120 * Double(i) / 16000, hum: Double = 0.1 * (1 - soft) * sin(turn)
      last = soft * last + (1 - soft) * hiss
      x.append(Float(last + hum))
    }
    return Self.even(x, seconds)
  }
  /// Real sounds that macOS or Apple's music apps put on a Mac. One that isn't there is left out.
  static func onThisMac(_ path: String, _ seconds: Double) -> [Float]? {
    let to = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1)!
    guard let f = try? AVAudioFile(forReading: URL(fileURLWithPath: path)), let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(min(Double(f.length), f.processingFormat.sampleRate * seconds))),
      (try? f.read(into: b, frameCount: b.frameCapacity)) != nil, let c = AVAudioConverter(from: f.processingFormat, to: to), let o = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: AVAudioFrameCount(seconds * 16000) + 64) else { return nil }
    var given = false
    c.convert(to: o, error: nil) { _, s in if given { s.pointee = .endOfStream; return nil }; given = true; s.pointee = .haveData; return b }
    return even(Array(UnsafeBufferPointer(start: o.floatChannelData![0], count: Int(o.frameLength))), seconds)
  }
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
  /// Goes on beside everything else, over and over.
  private var behind: [Float] = [], behindAt = 0
  func beside(_ x: [Float]) { lock.withLock { behind = x; behindAt = 0 } }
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
        if !behind.isEmpty { for k in 0..<320 { p[k] += behind[(behindAt + k) % behind.count] }; behindAt += 320 }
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
  // "Let me check.", then the answer as soon as it is over, with a number of its own.
  for leak in part == "line" ? [Float(0), 0.01, 0.03, 0.1] : [] {
    n += 2
    let from = room.said.count, line = n - 1, answer = n
    room.leak = leak
    mouth.say(n: line, i: 0, "Let me check."); mouth.end(n: line)
    while !room.said.dropFirst(from).contains(where: { $0.1 == .voice(.done(n: line)) }) { await nap(0.01) }
    for (i, text) in ANSWER.prefix(2).enumerated() { mouth.say(n: answer, i: i, text) }
    mouth.end(n: answer)
    await nap(13)
    let said = room.said.dropFirst(from).map(\.1), turns = said.filter { if case .turn = $0 { true } else { false } }
    test("\"Let me check.\", then the answer, \(leak) of the voice coming back: both are said, evenly, and nothing is a turn", said.contains(.voice(.done(n: answer))) && turns.isEmpty && !mouth.evenness.touched, "\(mouth.evenness) \(turns)")
    mouth.hush(n: answer); await nap(1)
  }
  if part == "line" {
    n += 1
    room.leak = 0.01
    let from = room.said.count, stop = await room.voice("Stop.", "Rishi")
    mouth.say(n: n, i: 0, "Okay, let me look."); mouth.end(n: n)
    await nap(0.6)
    room.play(stop); await nap(3)
    let said = room.said.dropFirst(from).map(\.1)
    test("\"stop\" over that line is heard", said.contains(.live("Stop")) || said.contains { if case .turn(let s) = $0 { CutIn.isStop(CutIn.tokens(s)) } else { false } }, "\(said.filter { if case .level = $0 { false } else { true } })")
  }
  // Nobody speaks: from echo removal that works to none at all.
  for leak in part == "alone1" ? [Float(0.003), 0.01, 0.03] : part == "alone2" ? [0.1, 0.3, 0.6] : [] {
    let g = await over([], leak: leak, wait: 13)
    test("alone in the room, \(leak) of it coming back: it says all of it, evenly, and nothing is a turn", g.said.contains(.voice(.done(n: n))) && g.turns.isEmpty && !g.said.contains(.live("Stop")) && !g.even.touched, "\(g.even) \(g.said.filter { if case .level = $0 { false } else { true } })")
  }
}

let LOGIC = "/Library/Application Support/Logic/Alchemy Samples/Vocals/", LOOPS = "/Library/Audio/Apple Loops/Apple/"
let RINGS = "/System/Library/PrivateFrameworks/ToneLibrary.framework/Versions/A/Resources/Ringtones/"
/// Sound that isn't meant for Wright, with Wright silent, at work or speaking.
func around(_ part: String, _ room: Room, _ mouth: Mouth) async {
  mouth.use("Tessa", wordsPerMinute: 225)
  await nap(1)
  var baby = Baby(), n = 100
  let words = { (from: Int) in room.said.dropFirst(from).compactMap { if case .live(let s) = $0.1 { s } else if case .turn(let s) = $0.1 { "turn: " + s } else { nil } } }
  let sounds: [(String, [Float]?)] = [
    ("a baby crying", baby.cries(6)), ("a baby babbling", baby.babbles(6)), ("a baby cooing", baby.coos(6)), ("chewing", baby.chews(6)),
    ("a cough", Baby.onThisMac(LOGIC + "Choir/Choir Words And FX/Choir Female Cough 02.wav", 6)),
    ("music", Baby.onThisMac(LOOPS + "02 Electro House/Classic Anthem Music.caf", 6)), ("music with voices", Baby.onThisMac(LOOPS + "07 Chillwave/Before Dawn Vox.caf", 6)),
  ]
  let more: [(String, [Float]?)] = [
    ("sneezing", baby.sneezes(8)), ("laughter", baby.laughs(8)), ("a fan", baby.blows(8, 0.9).map { $0 * 0.3 }), ("a kitchen", baby.cooks(8)), ("typing", baby.types(8)), ("knocking", baby.knocks(8)),
    ("a doorbell", Baby.onThisMac(RINGS + "Doorbell.m4r", 8)), ("a phone", Baby.onThisMac(RINGS + "Old Phone.m4r", 8)), ("a dog", Baby.onThisMac(RINGS + "Bark.m4r", 8)),
    ("a motorcycle", Baby.onThisMac(RINGS + "Motorcycle.m4r", 8)), ("a car horn", Baby.onThisMac(RINGS + "Old Car Horn.m4r", 8)),
  ]
  // The classifier takes this laughter for speech, so Wright waits for it or falls silent. Nothing is sent.
  for (what, x) in ["others1", "others2"].contains(part) ? sounds : ["others3", "others4"].contains(part) ? more : [] {
    guard let x else { print("     not on this Mac:", what); continue }
    n += 1
    let from = room.said.count, over = part == "others2" || part == "others4"
    // The answer comes 2.5 s into the sound, or the sound 1 s into the answer.
    if !over { room.beside(x); await nap(2.5) }
    let asked = now()
    for (i, line) in ANSWER.prefix(over ? 3 : 1).enumerated() { mouth.say(n: n, i: i, line) }
    mouth.end(n: n)
    if over { await nap(1); room.beside(x) }
    await nap(over ? 5 : 3)
    let began = (room.said.dropFirst(from).first { $0.1 == .voice(.on(n: n, i: 0)) }?.0 ?? .infinity) - asked, even = mouth.evenness
    room.beside([]); mouth.hush(n: n)
    await nap(1.2)
    test(over ? "\(what) over Wright's voice: it goes on evenly, and nothing is words" : "\(what): nothing is words, and Wright's answer begins at once", words(from).isEmpty && (what == "laughter" || began < 1 && (!over || !even.touched)), String(format: "began after %.2f s; ", began) + "\(over ? "\(even)" : "") \(words(from))")
  }
  // Speech that isn't the owner's. Nothing here can know that, so this only says what goes to Wright, by how loud it is.
  if part == "others5" {
    let music = Baby.onThisMac(LOOPS + "02 Electro House/Classic Anthem Music.caf", 6)
    for (what, line, who, tune) in [("somebody in the room", "Did you put the milk back in the fridge?", "Daniel", false), ("a TV, with music", "And now the weather for the rest of the week.", "Karen", true)] {
      let voice = await room.voice(line, who), even = asLoudAsSpeech(voice)
      for by in [Float(1), 0.3, 0.15, 0.08, 0.04] {
        // From across a room more of it arrives by way of the walls: 40 to 160 ms later.
        var x = voice.map { $0 * even * by } + [Float](repeating: 0, count: 8000)
        if by < 1 { for i in stride(from: x.count - 1, through: 2560, by: -1) {
          let first: Float = 0.5 * x[i - 640], second: Float = 0.35 * x[i - 1360], third: Float = 0.25 * x[i - 2560]
          x[i] += first + second + third
        } }
        if tune, let music { for i in x.indices { x[i] += 0.3 * by * music[i % music.count] } }
        let from = room.said.count
        room.play(x)
        await nap(Double(x.count) / 16000 + 5)
        print(String(format: "     %@, %.0f dB: ", what, 20 * log10(by)), words(from).filter { $0.hasPrefix("turn") })
      }
    }
  }
  // A baby that began before Wright's answer, and goes on after it.
  if part == "beside3" {
    room.leak = 0.0013
    let sounds = [("crying", baby.cries(13)), ("babbling", baby.babbles(13)), ("cooing", baby.coos(13))]
    func say(_ text: String, _ who: String) async -> [Float] {
      let voice = await room.voice(text, who), by = asLoudAsSpeech(voice)
      return voice.map { $0 * by }
    }
    let stop = await say("Stop.", "Rishi"), yes = await say("Yes.", "Rishi"), over = await say("Which one is more important?", "Samantha")
    for (what, x) in sounds { for (words, voice, during) in [("Stop.", stop, true), ("Which one is more important?", over, true), ("Yes.", yes, false)] {
      n += 1
      let from = room.said.count
      room.beside(x); await nap(1)
      for (i, line) in (during ? ANSWER : ["Shall I go ahead?"]).enumerated() { mouth.say(n: n, i: i, line) }
      mouth.end(n: n)
      await nap(during ? 1.5 : 3)
      let start = now()
      room.play(voice)
      await nap(Double(voice.count) / 16000 + (during ? 2 : 1))
      let said = { room.said.dropFirst(from).first { if case .turn = $0.1 { true } else { false } }?.0 }
      while !during, said() == nil, now() - start < 10 { await nap(0.1) }
      let silent = (room.voice(since: start).last { $0.loud > 0.001 }?.at ?? start) - start
      room.beside([]); await nap(1.2)
      let turns = room.said.dropFirst(from).compactMap { if case .turn(let s) = $0.1 { s } else { nil } }, first = String(plain(words).prefix(5))
      test("\"\(words)\" with a baby \(what) from before the answer\(during ? ": Wright is silent soon" : " until after it: it arrives")", silent < 1.2 && (words == "Stop." || turns.contains { plain($0).contains(first.trimmingCharacters(in: .whitespaces)) }), (during ? String(format: "silent %.2f s after its start; ", silent) : String(format: "%.2f s after its start; ", (said() ?? .infinity) - start)) + "\(turns)")
      mouth.hush(n: n); await nap(0.3)
    } }
  }
  // The owner beside a baby as loud as they are, that goes on after them.
  let behind = part == "beside4" ? (more + sounds.suffix(4)).compactMap { s in s.1.map { (s.0, $0) } } : [("a baby crying", baby.cries(13)), ("a baby babbling", baby.babbles(13)), ("a baby cooing", baby.coos(13))]
  let lines = part == "beside1" ? [("What is running right now?", "Rishi"), ("Tell me about the one that failed last night.", "Samantha")] : part == "beside2" ? [("Yes.", "Rishi"), ("Stop.", "Samantha")] : part == "beside4" ? [("Which one is more important?", "Rishi")] : []
  for (what, x) in behind { for (line, who) in lines {
    let voice = await room.voice(line, who), by = asLoudAsSpeech(voice), from = room.said.count
    room.beside(x); await nap(1.5)
    room.play(voice.map { $0 * by })
    let ended = now() + Double(voice.count) / 16000
    await nap(Double(voice.count) / 16000 + 1)
    while !room.said.dropFirst(from).contains(where: { if case .turn = $0.1 { true } else { false } }), now() - ended < 10 { await nap(0.1) }
    room.beside([]); await nap(1.5)
    let turns = room.said.dropFirst(from).compactMap { if case .turn(let s) = $0.1 { ($0.0 - ended, s) } else { nil } }
    let want = plain(line).split(separator: " "), got = plain(turns.map(\.1).joined(separator: " ")).split(separator: " "), kept = want.filter(got.contains).count
    let most: Bool = kept * 4 >= want.count * 3, noOthers: Bool = what == "laughter" || got.count <= want.count + 1
    let right: Bool = want.count == 1 ? turns.count <= 1 : turns.count == 1 && most && noOthers
    test("\"\(line)\" beside \(what): \(want.count > 1 ? "one turn, with its words and no others" : "one turn at most")", right, "\(kept) of \(want.count) words\(turns.isEmpty ? ", lost" : ""); " + turns.map { String(format: "%.2f s after it: %@", $0.0, $0.1) }.joined(separator: " | "))
  } }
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
  // The finish check is only just sure of the last one, so now and then it waits the full 4.7 s. Said again, the reader gives
  // its last word a late end.
  for line in ["What is running right now?", "Which one is more important?"] + Array(repeating: "Tell me about the one that failed last night.", count: 4) {
    let r = await hear([line], quiet: 5.5)
    test("one sentence is one turn", r.turns.count == 1 && plain(r.turns.first ?? "") == plain(line), String(format: "%.2f s after the last sound: %@", r.turnAfter, r.turns.joined(separator: " | ")))
  }
  let busyLoad = (processor() - busy) / (now() - busyAt) * 100
  var u = rusage(); getrusage(RUSAGE_SELF, &u)
  print(String(format: "     load of this process: %.1f%% of one core in a quiet room, %.1f%% while someone talks; memory at most %d MB", calmLoad, busyLoad, u.ru_maxrss / 1_000_000))
  } else if part.hasPrefix("others") || part.hasPrefix("beside") {
    await around(part, room, mouth)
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
  if let part = CommandLine.arguments.last, ["talk", "edges", "stop1", "stop2", "cutin", "alone1", "alone2", "burst1", "burst2", "burst3", "burst4", "soft", "line", "others1", "others2", "others3", "others4", "others5", "beside1", "beside2", "beside3", "beside4"].contains(part) { await speech(part) }
  print(bad == 0 ? "ALL OK" : "\(bad) FAILED")
  exit(bad == 0 ? 0 : 1)
}
RunLoop.main.run()
