import AVFoundation

/// What the helper tells Studio, one line of JSON each. Words go only to Studio, through its own pipe.
enum Said: Equatable {
  case ready, level(Int), live(String), thinking, turn(String), noise, failed(String), voice(Voiced)
  var line: String {
    let o: [String: Any] = switch self {
    case .ready: ["t": "ready"]
    case .level(let n): ["t": "level", "n": n]
    case .live(let s): ["t": "live", "text": s]
    case .thinking: ["t": "thinking"]
    case .turn(let s): ["t": "turn", "text": s]
    case .noise: ["t": "noise"]
    case .failed(let why): ["t": "failed", "why": why]
    case .voice(.on(let n, let i)): ["t": "voice", "s": "on", "n": n, "i": i]
    case .voice(.done(let n)): ["t": "voice", "s": "done", "n": n]
    case .voice(.cut(let n)): ["t": "voice", "s": "cut", "n": n]
    case .voice(.failed(let n)): ["t": "voice", "s": "failed", "n": n]
    }
    return String(decoding: (try? JSONSerialization.data(withJSONObject: o, options: .sortedKeys)) ?? Data(), as: UTF8.self)
  }
}

/// What Studio tells the helper, one line of JSON each. Anything else is dropped.
func obey(_ line: Data, _ mouth: Mouth) {
  guard let o = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any], let t = o["t"] as? String else { return }
  if t == "voice", let name = o["name"] as? String, let speed = o["speed"] as? Double { return mouth.use(name, wordsPerMinute: speed) }
  guard let n = o["n"] as? Int else { return }
  switch t {
  case "say": if let i = o["i"] as? Int, let text = o["text"] as? String { mouth.say(n: n, i: i, text) }
  case "end": mouth.end(n: n)
  case "hush": mouth.hush(n: n)
  default: break
  }
}

/// Reads Studio's lines. Studio holds the other end of the input open for as long as it lives, so its closing ends the
/// helper, and the microphone and the voice with it, even when Studio is killed.
func endWhenInputCloses(_ mouth: Mouth? = nil) {
  Thread.detachNewThread {
    var rest = Data()
    while case let more = FileHandle.standardInput.availableData, !more.isEmpty {
      rest += more
      while let end = rest.firstIndex(of: 10) {
        if let mouth { obey(rest[rest.startIndex..<end], mouth) }
        rest = Data(rest[(end + 1)...])
      }
      if rest.count > 100_000 { rest = Data() }
    }
    exit(0)
  }
}

/// Turns one stream of sound into turns of words, and ends Wright's voice when the owner speaks over it. It never opens a
/// microphone: `Microphone` or a test hands it sound.
final class Listener: @unchecked Sendable {
  private let words: Transcriber, check: FinishCheck, mouth: Mouth, sense = SpeechSense(), say: (Said) -> Void
  private let q = DispatchQueue(label: "sound")
  private var hearing = Hearing(), toWords: AVAudioConverter?, from: AVAudioFormat?, arrivedAt = now()

  init(words: Transcriber, check: FinishCheck, mouth: Mouth, say: @escaping (Said) -> Void) { self.words = words; self.check = check; self.mouth = mouth; self.say = say; hearing.likeOwn = mouth.like }
  /// Bursts of Wright's own voice that were left alone, since the talk began.
  var bursts: Int { held { hearing.bursts } }

  func hear(_ b: AVAudioPCMBuffer) {
    q.async { [self] in
      if from != b.format { from = b.format; toWords = AVAudioConverter(from: b.format, to: words.format); toWords?.primeMethod = .none }
      let room = AVAudioFrameCount(Double(b.frameLength) * words.format.sampleRate / b.format.sampleRate) + 32
      guard let toWords, let out = AVAudioPCMBuffer(pcmFormat: words.format, frameCapacity: room) else { return }
      var given = false
      toWords.convert(to: out, error: nil) { _, s in
        if given { s.pointee = .noDataNow; return nil }
        given = true; s.pointee = .haveData; return b
      }
      guard out.frameLength > 0 else { return }
      arrivedAt = now()
      let voice = mouth.loudness
      hearing.hear(Self.floats(out), voice: voice)
      if voice != nil { sense.hear(out) } else { sense.forget() }
      words.hear(out)
    }
  }
  private static func floats(_ b: AVAudioPCMBuffer) -> [Float] {
    let n = Int(b.frameLength)
    if let p = b.floatChannelData { return Array(UnsafeBufferPointer(start: p[0], count: n)) }
    if let p = b.int16ChannelData { return (0..<n).map { Float(p[0][$0 * b.stride]) / 32768 } }
    return []
  }

  private func held<T>(_ body: () -> T) -> T { q.sync(execute: body) }

  /// Speech over Wright's voice silences it this long after it began, before any word is recognised: a "stop" is over sooner
  /// than its word is known.
  static let speechToPause = 0.4

  /// Only the tests set it: why the voice was left alone or ended.
  var note: ((String) -> Void)?

  /// Runs until cancelled, or until sound or the speech reader stops.
  func run() async {
    var live = "", level = 0, tick = 0, asked = -1.0
    /// The turn began over Wright's voice, so its words may be Wright's own; what it has turned out to be so far.
    var over = false, begun = false, speech = false, meant = CutIn.Meaning.nothing
    func newTurn() { held { hearing.newTurn() }; words.clear(); live = ""; asked = -1; begun = false; over = false; speech = false; meant = .nothing }
    func end(_ how: CutIn.Meaning) {
      meant = how
      if let n = mouth.answer { mouth.hush(n: n) }
      if how == .stop { say(.live("Stop")) }
    }
    held { arrivedAt = now() }
    newTurn()
    while !Task.isCancelled {
      try? await Task.sleep(for: .milliseconds(20))
      let (h, arrived) = held { (hearing, arrivedAt) }
      if words.failed { return say(.failed("reader")) }
      if now() - arrived > 3 { return say(.failed("sound")) }
      tick += 1
      if tick % 4 == 0, h.level != level { level = h.level; say(.level(level)) }
      // Wright doesn't begin while the owner is in the middle of something.
      mouth.hold(h.hasTurn && (h.quiet < 1 || !live.isEmpty))
      let sounding = mouth.loudness != nil
      guard h.hasTurn else {
        // Said too softly to stand out from the voice, but the words are there.
        if sounding, CutIn.meaning(words.text, own: mouth.words) == .stop { end(.stop); say(.noise); newTurn() }
        continue
      }
      if !begun { begun = true; over = sounding }
      // A word's time can be a little early. Over the voice, what came before is Wright's own.
      words.forget(before: h.began - (over ? 0 : 0.3))
      let text = words.text
      if over, meant == .nothing {
        switch CutIn.meaning(text, own: mouth.words, sure: speech && h.knowsEcho) {
        case .stop: end(.stop)
        case .words: end(.words)
        default:
          if sense.sure >= 2, h.quiet < 0.2, !h.steady { speech = true; mouth.low(true) }
          if speech, h.fed - h.began >= Self.speechToPause { mouth.pause() }
          if h.quiet > 0.4, !mouth.paused { mouth.low(false) }
        }
      }
      if !over || meant == .words, text != live, wordCount(text) > 0 { live = text; say(.live(over ? CutIn.withoutEcho(text, own: mouth.words) : text)) }
      guard h.quiet >= Hearing.quietToAsk else { continue }
      if h.quiet < Hearing.quietToEnd, !over || meant == .words {
        if asked == h.lastLoud { continue }
        asked = h.lastLoud
        if check.ask(h.forCheck) <= 0.5 { if !live.isEmpty { say(.thinking) }; continue }
      }
      let whole = await words.settle(lastSound: h.lastLoud)
      if held({ hearing.lastLoud }) > h.lastLoud + 0.15 { continue }  // still talking: one longer turn
      if over, meant == .nothing {
        var last = CutIn.meaning(whole, own: mouth.words, sure: speech && h.knowsEcho)
        // One word nobody planned for, said over the voice, is a misheard "stop" far more often than a question.
        if last == .word { last = speech ? .stop : .nothing }
        if last == .stop || last == .words { end(last) } else {
          note?("heard \(whole), \(last), speech \(speech), paused \(mouth.paused), knows \(h.knowsEcho)")
          // "Mm-hm", or only its own echo: Wright goes on. When somebody did speak and no word was understood it stays quiet: a
          // missed "stop" must not start it again.
          let echo = last == .own && (!h.knowsEcho || !h.clear)
          if echo { held { hearing.wasEcho() } }
          if last != .listening, !echo, mouth.paused { if let n = mouth.answer { mouth.hush(n: n) } } else { mouth.resume() }
          say(.noise); newTurn()
          continue
        }
      }
      say(Self.turn(over ? CutIn.withoutEcho(whole, own: mouth.words) : whole, stopped: meant == .stop))
      newTurn()
    }
  }

  /// What to pass on. After a "stop", words of Wright's own before it are left out, and a "stop" that the settled text spells in
  /// another way is still only "stop".
  static func turn(_ whole: String, stopped: Bool) -> Said {
    if stopped {
      if let at = whole.range(of: "\\bstop\\b", options: [.regularExpression, .caseInsensitive]) { return .turn(String(whole[at.lowerBound...])) }
      if wordCount(whole) < 3 { return .turn("Stop") }
    }
    return wordCount(whole) == 0 ? .noise : .turn(whole)
  }
}
