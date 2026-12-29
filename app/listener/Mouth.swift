import AVFoundation

/// How Wright's voice is getting on, for Studio: `n` is the answer, `i` the sentence.
enum Voiced: Equatable { case on(n: Int, i: Int), done(n: Int), cut(n: Int), failed(n: Int) }

/// How evenly an answer was said, in numbers only: what the listener did to the voice, and whether the sound came on time.
struct Evenness: Equatable {
  var lowered = 0, paused = 0, restarted = 0, cut = 0
  /// Times the sound engine asked for more, those over 30 ms after the last (it asks every 11), and those that skipped some.
  var cycles = 0, late = 0, skipped = 0, longestWait = 0.0
  var touched: Bool { lowered + paused + restarted + cut > 0 }
}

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

  private struct Line { let n: Int, i: Int, text: String; var sound: [Float] = [], made = false, told = false, tone = false }
  private enum Want { case play, low, paused, cut }
  private let lock = NSLock(), making = DispatchQueue(label: "voice"), telling = DispatchQueue(label: "voice.tell"), listener: (Voiced) -> Void
  private var name = "", speed = 200.0
  private var lines: [Line] = [], line = 0, at = 0  // what is played now: `lines[line]`, from sample `at`
  /// What the answer before this one said, and when it ended: the reader can write it down a moment later.
  private var earlier = (words: "", at: -100.0)
  private var ends = -1, refused = -1, told = -1  // answers: whose last sentence is in, no more of, and told to be over
  private var want = Want.play {
    didSet {
      guard want != oldValue else { return }
      if want == .low { even.lowered += 1 } else if want == .paused { even.paused += 1 } else if want == .cut, line < lines.count { even.cut += 1 }
    }
  }
  private var gain: Float = 1, held = false
  private var even = Evenness(), over = Evenness(), nextSample = -1.0, askedAt = 0.0, toneAt = -100.0
  /// The last second it played, for `like`: kept in memory, written over all the time.
  private var played = [Float](repeating: 0, count: Int(rate)), playedAt = 0
  private var step = 0, power: Float = 0, clock = 0.0, lastVoice = -100.0, loud: [(at: Double, db: Float)] = []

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
      if lines.last?.n != n { drop(); even = Evenness(); askedAt = 0; nextSample = -1 }
      lines.append(Line(n: n, i: i, text: text))
      return true
    }
    if ok { making.async { [self] in make(n, i, text) } }
  }
  /// A short tone of two notes, as answer `n`: Studio heard the owner's phrase (D243). It doesn't wait for somebody who is
  /// speaking, and it isn't counted as the voice, so nothing said beside it is taken for an echo. For that it begins only when
  /// the voice is out of the room (`tail`): before, a word on the tone would be compared with the voice, and with the tone (D269).
  func ring(n: Int) {
    lock.withLock {
      guard n > refused else { return }
      if lines.last?.n != n { drop(); even = Evenness(); askedAt = 0; nextSample = -1 }
      lines.append(Line(n: n, i: 0, text: "", sound: Self.tone, made: true, tone: true))
      ends = max(ends, n)
    }
  }
  /// Whether the tone may be in the room now.
  var ringing: Bool { lock.withLock { now() - toneAt < 0.3 } }
  /// The two notes, in Hz.
  static let notes = [660.0, 880.0]
  static let tone: [Float] = notes.flatMap { hz in
    let count = Int(0.09 * rate)
    return (0..<count).map { k in
      let edge = pow(sin(min(1, Float(min(k, count - 1 - k)) / Float(0.03 * rate)) * .pi / 2), 2)
      return Float(sin(2 * Double.pi * hz * Double(k) / rate)) * 0.08 * edge
    }
  }
  /// Answer `n` won't be said.
  func fail(n: Int) { lock.withLock { refuse(n) }; tell(.failed(n: n)) }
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
  /// The answer being said, or the last one, and the last one that is over.
  var evenness: Evenness { lock.withLock { even } }
  var lastEvenness: Evenness { lock.withLock { over } }
  var paused: Bool { lock.withLock { want == .paused } }
  /// Waits to begin while the owner is in the middle of a sentence. It never stops what has begun.
  func hold(_ on: Bool) { lock.withLock { held = on } }

  /// Some of an answer is being said, or is about to be.
  var speaking: Bool { lock.withLock { want != .cut && line < lines.count } }
  /// Every sentence of the answer being said, or the last one said, and for a moment of the one before it: "Let me check." has
  /// hardly ended when the answer begins.
  var words: String { lock.withLock { ((now() - earlier.at < 3 ? [earlier.words] : []) + lines.map(\.text)).joined(separator: " ") } }

  /// The same of this answer alone, without the one before it.
  var ownWords: String { lock.withLock { lines.map(\.text).joined(separator: " ") } }

  // MARK: the sound

  static let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!
  /// The voice as a part of a sound engine.
  func source() -> AVAudioSourceNode {
    AVAudioSourceNode(format: Self.format) { [weak self] silent, when, count, list in
      self?.asked(when.pointee.mSampleTime, Int(count))
      let b = UnsafeMutableAudioBufferListPointer(list)[0]
      guard let p = b.mData?.assumingMemoryBound(to: Float.self) else { return noErr }
      if let self { silent.pointee = ObjCBool(!self.render(p, Int(count))) } else { p.update(repeating: 0, count: Int(count)); silent.pointee = true }
      return noErr
    }
  }

  private func asked(_ sample: Double, _ count: Int) {
    lock.withLock {
      let t = now()
      even.cycles += 1
      if askedAt > 0 { even.longestWait = max(even.longestWait, t - askedAt); if t - askedAt > 0.03 { even.late += 1 } }
      if nextSample >= 0, abs(sample - nextSample) > 2 { even.skipped += 1 }
      askedAt = t; nextSample = sample + Double(count)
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
        var x: Float = 0, tone = false
        // Nobody's voice lowers the tone or makes it wait: Studio's 5 seconds to stop it begin with it.
        let rings = want != .cut && line < lines.count && lines[line].tone
        if gain != target { gain = target > gain ? min(target, gain + change) : max(target, gain - change) }
        if gain == 0, want == .cut { drop() }
        if gain == 0, want == .paused, !rings { if at > 0 { even.restarted += 1 }; at = 0 }
        while line < lines.count, lines[line].made, at >= lines[line].sound.count { line += 1; at = 0 }
        if line < lines.count, at < lines[line].sound.count, gain > 0 || rings, lines[line].tone ? at > 0 || now() - lastVoice > Self.tail + 0.05 : !(held && line == 0 && at == 0) {
          if !lines[line].told { lines[line].told = true; news.append(.on(n: lines[line].n, i: lines[line].i)) }
          x = lines[line].sound[at] * (rings ? 1 : gain)
          tone = lines[line].tone
          if tone { toneAt = now() }
          at += 1
          any = true
        }
        out[k] = x
        played[playedAt] = x; playedAt = (playedAt + 1) % played.count
        measure(tone ? 0 : x)
      }
      if let last = lines.last, line == lines.count, last.n <= ends, last.n > told, last.n > refused { told = last.n; over = even; news.append(.done(n: last.n)) }
    }
    for v in news { tell(v) }
    return any
  }
  private func drop() {
    if let last = lines.last, last.n <= refused, last.n > told { told = last.n; over = even; tell(.cut(n: last.n)) }
    if !lines.isEmpty { earlier = (lines.map(\.text).joined(separator: " "), now()) }
    lines.removeAll(); line = 0; at = 0; want = .play; gain = 1
  }
  private func measure(_ x: Float) {
    power += x * x; step += 1
    guard step == Int(Self.rate / 50) else { return }
    clock = now()
    let db = 10 * log10(max(power / Float(step), 1e-9))
    if db > -60 { lastVoice = clock }
    loud.append((clock, db))
    if loud.count > 50 { loud.removeFirst() }
    step = 0; power = 0
  }
  /// How much `heard`, just now and at `Hearing.rate`, is this voice coming back, 0 to 1.
  func like(_ heard: [Float], smoothed: Bool = false) -> Float {
    let last = lock.withLock { Array(played[playedAt...] + played[..<playedAt]) }
    let step = Self.rate / Double(Hearing.rate), want = heard.count + Int(Self.tail * Double(Hearing.rate))
    let count = min(want, Int(Double(last.count - 1) / step)), from = Double(last.count - 1) - Double(count) * step
    let same = (0..<count).map { k -> Float in
      let x = from + Double(k) * step, i = Int(x), part = Float(x - Double(i))
      return last[i] * (1 - part) + last[i + 1] * part
    }
    return smoothed ? sameSound(smooth(heard), in: smooth(same)) : sameSound(heard, in: same)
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
