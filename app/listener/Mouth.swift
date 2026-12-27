import AVFoundation

/// How Wright's voice is getting on, for Studio: `n` is the answer, `i` the sentence.
enum Voiced: Equatable { case on(n: Int, i: Int), done(n: Int), cut(n: Int), failed(n: Int) }

/// Wright's voice: sentences in, sound out. It makes sound in memory only, and whoever plays it asks for the next samples
/// (`render`), so a fade is exact and a test needs no speaker. `loudness` says how loud it was just now: what the
/// microphone may hear of it.
final class Mouth: @unchecked Sendable {
  static let rate = kVoiceRate
  /// Long enough not to click, short enough to be "at once".
  static let cutFade = 0.06
  static let lowGain: Float = 0.3
  /// The sound reaches the room, and comes back from it, this much later at most.
  static let tail = 0.5

  private struct Line { let n: Int, i: Int, text: String; var sound: [Float] = [], made = false, told = false }
  private enum Want { case play, low, paused, cut }
  private let lock = NSLock(), making = DispatchQueue(label: "voice"), telling = DispatchQueue(label: "voice.tell"), listener: (Voiced) -> Void
  private var name = "", speed = 200.0
  private var lines: [Line] = [], line = 0, at = 0  // what is played now: `lines[line]`, from sample `at`
  private var ends = -1, refused = -1, told = -1  // answers: whose last sentence is in, no more of, and told to be over
  private var want = Want.play, gain: Float = 1, held = false
  private var step = 0, power: Float = 0, clock = 0.0, loud: [(at: Double, db: Float)] = []

  init(tell: @escaping (Voiced) -> Void) { listener = tell }
  /// In order, and never on the sound engine's thread, which must not wait for a pipe.
  private func tell(_ v: Voiced) { telling.async { [listener] in listener(v) } }

  /// Which voice, and how fast. The first use of a voice loads it, so that is done before it is needed.
  func use(_ name: String, wordsPerMinute: Double) {
    let new = lock.withLock { () -> Bool in defer { self.name = name; speed = wordsPerMinute }; return self.name != name }
    if new { making.async { speakInMemory(name, wordsPerMinute, "Yes.", { true }, { _, _ in }) } }
  }

  func say(n: Int, i: Int, _ text: String) {
    let ok = lock.withLock { () -> Bool in
      guard n > refused else { return false }
      if let last = lines.last, last.n != n { drop() }
      lines.append(Line(n: n, i: i, text: text))
      return true
    }
    if ok { making.async { [self] in make(n, i, text) } }
  }
  /// Nothing more is coming for answer `n`.
  func end(n: Int) { lock.withLock { ends = max(ends, n) } }

  private func make(_ n: Int, _ i: Int, _ text: String) {
    let (name, speed) = lock.withLock { (self.name, self.speed) }
    let mine = { (l: Line) in l.n == n && l.i == i }
    let ok = speakInMemory(name, speed, text, { [self] in lock.withLock { lines.contains(where: mine) } }) { [self] p, count in
      lock.withLock { if let k = lines.firstIndex(where: mine) { lines[k].sound += UnsafeBufferPointer(start: p, count: count) } }
    }
    let failed = lock.withLock { () -> Bool in
      guard let k = lines.firstIndex(where: mine) else { return false }
      lines[k].made = true
      if !ok { refuse(n) }
      return !ok
    }
    if failed { tell(.failed(n: n)) }
  }

  // MARK: what the owner does to it

  /// Ends answer `n`, and any before it, for good. What is sounding fades out in `cutFade`.
  func hush(n: Int) { lock.withLock { refuse(n) } }
  /// The answer being said now, or the last one said.
  var answer: Int? { lock.withLock { lines.last?.n } }
  private func refuse(_ n: Int) {
    refused = max(refused, n)
    if let last = lines.last, last.n <= refused { want = .cut }
  }
  /// Lower while the owner may be talking, and back.
  func low(_ on: Bool) { lock.withLock { if want == .play || want == .low { want = on ? .low : .play } } }
  /// Silent, with its place kept.
  func pause() { lock.withLock { if want == .play || want == .low { want = .paused } } }
  /// Carries on from the start of the sentence it was in.
  func resume() { lock.withLock { if want == .paused || want == .low { want = .play } } }
  var paused: Bool { lock.withLock { want == .paused } }
  /// Waits to begin while the owner is in the middle of a sentence. It never stops what has begun.
  func hold(_ on: Bool) { lock.withLock { held = on } }

  /// Some of an answer is being said, or is about to be.
  var speaking: Bool { lock.withLock { want != .cut && line < lines.count } }
  /// Every sentence of the answer being said, or the last one said.
  var words: String { lock.withLock { lines.map(\.text).joined(separator: " ") } }

  // MARK: the sound

  static let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!
  /// The voice as a part of a sound engine.
  func source() -> AVAudioSourceNode {
    AVAudioSourceNode(format: Self.format) { [weak self] silent, _, count, list in
      let b = UnsafeMutableAudioBufferListPointer(list)[0]
      guard let p = b.mData?.assumingMemoryBound(to: Float.self) else { return noErr }
      if let self { silent.pointee = ObjCBool(!self.render(p, Int(count))) } else { p.update(repeating: 0, count: Int(count)); silent.pointee = true }
      return noErr
    }
  }

  /// The next `count` samples. Called by the sound engine, on its own thread. Answers whether there is any sound in them.
  @discardableResult func render(_ out: UnsafeMutablePointer<Float>, _ count: Int) -> Bool {
    var news: [Voiced] = [], any = false
    lock.withLock {
      let target: Float = switch want { case .play: 1; case .low: Self.lowGain; case .paused, .cut: 0 }
      let fade: Double = switch want { case .play: 0.3; case .low: 0.12; case .paused: 0.1; case .cut: Self.cutFade }
      let change = Float(1 / (fade * Self.rate))
      for k in 0..<count {
        var x: Float = 0
        if gain != target { gain = target > gain ? min(target, gain + change) : max(target, gain - change) }
        if gain == 0, want == .cut { drop() }
        if gain == 0, want == .paused { at = 0 }
        while line < lines.count, lines[line].made, at >= lines[line].sound.count { line += 1; at = 0 }
        if line < lines.count, at < lines[line].sound.count, gain > 0, !(held && line == 0 && at == 0) {
          if !lines[line].told { lines[line].told = true; news.append(.on(n: lines[line].n, i: lines[line].i)) }
          x = lines[line].sound[at] * gain
          at += 1
          any = true
        }
        out[k] = x
        measure(x)
      }
      if let last = lines.last, line == lines.count, last.n <= ends, last.n > told, last.n > refused { told = last.n; news.append(.done(n: last.n)) }
    }
    for v in news { tell(v) }
    return any
  }
  private func drop() {
    if let last = lines.last, last.n <= refused, last.n > told { told = last.n; tell(.cut(n: last.n)) }
    lines.removeAll(); line = 0; at = 0; want = .play; gain = 1
  }
  private func measure(_ x: Float) {
    power += x * x; step += 1
    guard step == Int(Self.rate / 50) else { return }
    clock = now()
    loud.append((clock, 10 * log10(max(power / Float(step), 1e-9))))
    if loud.count > 50 { loud.removeFirst() }
    step = 0; power = 0
  }
  /// The loudest 20 ms the room may be hearing of it now, in dB, or nil when it has been silent long enough.
  var loudness: Float? {
    lock.withLock {
      let from = now() - Self.tail
      let most = loud.lazy.filter { $0.at >= from }.map(\.db).max() ?? -90
      return most > -60 ? most : nil
    }
  }
}
