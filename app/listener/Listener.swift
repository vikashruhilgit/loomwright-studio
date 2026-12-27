import AVFoundation

/// What the helper tells Studio, one line of JSON each. Words go only to Studio, through its own pipe.
enum Said: Equatable {
  case ready, level(Int), live(String), thinking, turn(String), noise, failed(String)
  var line: String {
    let o: [String: Any] = switch self {
    case .ready: ["t": "ready"]
    case .level(let n): ["t": "level", "n": n]
    case .live(let s): ["t": "live", "text": s]
    case .thinking: ["t": "thinking"]
    case .turn(let s): ["t": "turn", "text": s]
    case .noise: ["t": "noise"]
    case .failed(let why): ["t": "failed", "why": why]
    }
    return String(decoding: (try? JSONSerialization.data(withJSONObject: o, options: .sortedKeys)) ?? Data(), as: UTF8.self)
  }
}

/// Studio holds the other end of the input open for as long as it lives, so this ends the helper, and the microphone with
/// it, even when Studio is killed.
func endWhenInputCloses() {
  Thread.detachNewThread {
    while !FileHandle.standardInput.availableData.isEmpty {}
    exit(0)
  }
}

/// Turns one stream of sound into turns of words. It never opens a microphone: `Microphone` or a test hands it sound.
final class Listener: @unchecked Sendable {
  private let words: Transcriber, check: FinishCheck, say: (Said) -> Void
  private let q = DispatchQueue(label: "sound")
  private var hearing = Hearing(), toWords: AVAudioConverter?, from: AVAudioFormat?, arrivedAt = now()

  init(words: Transcriber, check: FinishCheck, say: @escaping (Said) -> Void) { self.words = words; self.check = check; self.say = say }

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
      hearing.hear(Self.floats(out))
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

  /// Runs until cancelled, or until sound or the speech reader stops.
  func run() async {
    var live = "", level = 0, tick = 0, asked = -1.0
    func newTurn() { held { hearing.newTurn() }; words.clear(); live = ""; asked = -1 }
    held { arrivedAt = now() }
    newTurn()
    while !Task.isCancelled {
      try? await Task.sleep(for: .milliseconds(30))
      let (h, arrived) = held { (hearing, arrivedAt) }
      if words.failed { return say(.failed("reader")) }
      if now() - arrived > 3 { return say(.failed("sound")) }
      tick += 1
      if tick % 3 == 0, h.level != level { level = h.level; say(.level(level)) }
      guard h.hasTurn else { continue }
      words.forget(before: h.began - 0.3)
      let text = words.text
      if text != live, wordCount(text) > 0 { live = text; say(.live(text)) }
      guard h.quiet >= Hearing.quietToAsk else { continue }
      if h.quiet < Hearing.quietToEnd {
        if asked == h.lastLoud { continue }
        asked = h.lastLoud
        if check.ask(h.forCheck) <= 0.5 { if !live.isEmpty { say(.thinking) }; continue }
      }
      let whole = await words.settle(lastSound: h.lastLoud)
      if held({ hearing.lastLoud }) > h.lastLoud + 0.15 { continue }  // still talking: one longer turn
      say(wordCount(whole) == 0 ? .noise : .turn(whole))
      newTurn()
    }
  }
}
