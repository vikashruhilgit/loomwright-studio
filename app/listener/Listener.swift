import AVFoundation

/// What the helper tells Studio, one line of JSON each. Words go only to Studio, through its own pipe.
enum Said: Equatable {
  case ready, level(Int), live(String), thinking, about(faint: Bool, noise: Bool), turn(String), noise, failed(String), voice(Voiced), watched(Int, ok: Bool)
  var line: String {
    let o: [String: Any] = switch self {
    case .ready: ["t": "ready"]
    case .level(let n): ["t": "level", "n": n]
    case .live(let s): ["t": "live", "text": s]
    case .thinking: ["t": "thinking"]
    case .about(let faint, let noise): ["t": "about", "faint": faint, "noise": noise]
    case .turn(let s): ["t": "turn", "text": s]
    case .noise: ["t": "noise"]
    case .failed(let why): ["t": "failed", "why": why]
    case .watched(let n, let ok): ["t": "watched", "n": n, "ok": ok]
    case .voice(.on(let n, let i)): ["t": "voice", "s": "on", "n": n, "i": i]
    case .voice(.done(let n)): ["t": "voice", "s": "done", "n": n]
    case .voice(.cut(let n)): ["t": "voice", "s": "cut", "n": n]
    case .voice(.failed(let n)): ["t": "voice", "s": "failed", "n": n]
    }
    return String(decoding: (try? JSONSerialization.data(withJSONObject: o, options: .sortedKeys)) ?? Data(), as: UTF8.self)
  }
}

/// What Studio tells the helper, one line of JSON each. Anything else is dropped.
func obey(_ line: Data, _ mouth: Mouth, _ watch: Watch? = nil) {
  guard let o = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any], let t = o["t"] as? String else { return }
  if t == "voice", let name = o["name"] as? String, let speed = o["speed"] as? Double { return mouth.use(name, wordsPerMinute: speed) }
  guard let n = o["n"] as? Int else { return }
  switch t {
  // Studio says a sentence while the owner can stop an email. Where that would drown a "no", it says that it couldn't.
  case "say" where watch?.drowned == true: mouth.fail(n: n)
  case "say": if let i = o["i"] as? Int, let text = o["text"] as? String { mouth.say(n: n, i: i, text) }
  case "end": mouth.end(n: n)
  case "hush": mouth.hush(n: n)
  case "ring": mouth.ring(n: n)
  case "watch": watch?.begin(n)
  case "watched": watch?.ask(n)
  default: break
  }
}

/// Reads Studio's lines. Studio holds the other end of the input open for as long as it lives, so its closing ends the
/// helper, and the microphone and the voice with it, even when Studio is killed.
func endWhenInputCloses(_ mouth: Mouth? = nil, _ watch: Watch? = nil) {
  Thread.detachNewThread {
    var rest = Data()
    while case let more = FileHandle.standardInput.availableData, !more.isEmpty {
      rest += more
      while let end = rest.firstIndex(of: 10) {
        if let mouth { obey(rest[rest.startIndex..<end], mouth, watch) }
        rest = Data(rest[(end + 1)...])
      }
      if rest.count > 100_000 { rest = Data() }
    }
    exit(0)
  }
}

/// Whether everything said in a stretch of time was heard. Studio sends an approved email only after a yes from here (D243), so
/// silence because nobody spoke is told from silence because nothing was heard.
final class Watch: @unchecked Sendable {
  /// The shortest word lasts longer than this, so no more sound than this may be missing. Exact zeros are missing sound: they
  /// come from a dead or muted microphone.
  static let missing = 0.15
  /// Sound from this long after the question holds everything said before it, and sound that isn't here by `late` is lost.
  static let onItsWay = 0.3, late = 1.0
  /// A "no" can be this much softer than the phrase was, in dB. It must still stand out from the room.
  static let softer: Float = 10
  private let lock = NSLock()
  /// Why it may not have been, for the log: lost sound, a sound, a word, or a room as loud as a soft "no".
  enum Why: String { case lost, sound, word, room }
  private var n: Int?, began = 0.0, heard = 0.0, asked: (n: Int, at: Double)?, whys: Set<Why> = [], new = false
  private var missed: Bool { !whys.isEmpty }

  func begin(_ n: Int, at time: Double = now()) { lock.withLock { (self.n, began, heard, asked, whys, new) = (n, time, 0, nil, [], true) } }
  /// Its number, once after each `begin`.
  func starts() -> Int? { lock.withLock { defer { new = false }; return new ? n : nil } }
  var number: Int? { lock.withLock { n } }
  /// Studio's own voice comes back so loud here that a "no" under it could be lost (`Hearing.echo`).
  private var loudEcho = false
  func echo(tooLoud: Bool) { lock.withLock { loudEcho = tooLoud } }
  /// The same, while Studio waits and hasn't asked yet.
  var drowned: Bool { lock.withLock { loudEcho && n != nil && asked == nil } }
  func ask(_ n: Int, at time: Double = now()) { lock.withLock { asked = (n, time) } }
  /// This many seconds of sound arrived.
  func sound(_ seconds: Double) { lock.withLock { heard += seconds } }
  /// Somebody may have said something that Studio wasn't told, or could have without being heard.
  func unsure(_ why: Why) { lock.withLock { _ = whys.insert(why) } }
  var reasons: [String] { lock.withLock { whys.map(\.rawValue).sorted() } }
  /// Whether it is time to answer: the sound until the question is here, or won't come.
  func due(at time: Double = now()) -> Bool {
    lock.withLock {
      guard let q = asked else { return false }
      if n != q.n || missed { return true }
      let whole = time - began - heard <= Self.missing
      if !whole, time > q.at + Self.late { whys.insert(.lost) }
      return missed || (whole && time >= q.at + Self.onItsWay)
    }
  }
  /// The answer. One question has one.
  func answer() -> Said? {
    lock.withLock {
      guard let q = asked else { return nil }
      defer { (n, asked) = (nil, nil) }
      return .watched(q.n, ok: n == q.n && !missed)
    }
  }
}

/// Turns one stream of sound into turns of words, and ends Wright's voice when the owner speaks over it. It never opens a
/// microphone: `Microphone` or a test hands it sound.
final class Listener: @unchecked Sendable {
  private let words: Transcriber, check: FinishCheck, mouth: Mouth, watch: Watch, sense = SpeechSense(), say: (Said) -> Void
  private let q = DispatchQueue(label: "sound")
  private var hearing = Hearing(), toWords: AVAudioConverter?, from: AVAudioFormat?, arrivedAt = now(), nobody = 0

  init(words: Transcriber, check: FinishCheck, mouth: Mouth, watch: Watch = Watch(), say: @escaping (Said) -> Void) { self.words = words; self.check = check; self.mouth = mouth; self.watch = watch; self.say = say; hearing.likeOwn = { mouth.like($0) }; hearing.likeOwnSmooth = { mouth.like($0, smoothed: true) } }
  /// Bursts of Wright's own voice that were left alone, since the talk began.
  var bursts: Int { held { hearing.bursts } }
  /// Sounds that were nobody speaking, since the talk began.
  var ignored: Int { held { nobody } }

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
      let voice = mouth.loudness, sound = Self.floats(out)
      if sound.contains(where: { $0 != 0 }) { watch.sound(Double(sound.count) / Double(Hearing.rate)) }
      if let n = watch.starts() { hearing.watch(n) }
      hearing.hear(sound, voice: voice, ringing: mouth.ringing)
      sense.hear(out)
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
  /// Words from this long before somebody is known to speak may be theirs. Older ones are a baby's, or music's.
  static let mayBeTheirs = 1.5

  /// This much softer than what was said before in this talk is faint: somebody far away, or turned away. Only a hint for Wright:
  /// the owner can be quiet too, so nothing is dropped for it.
  static let faint: Float = 12
  static func isFaint(_ db: Float, before: [Float]) -> Bool { !before.isEmpty && db < before.sorted()[before.count / 2] - faint }

  /// What each time to stop came to, in numbers only: whether all was heard, and what there was.
  var stretch: ((_ ok: Bool, _ why: [String], _ sounded: Double, _ loudest: Float, _ needed: Float) -> Void)?
  /// Only the tests set it: why the voice was left alone or ended.
  var note: ((String) -> Void)?

  /// Runs until cancelled, or until sound or the speech reader stops.
  func run() async {
    var loud: [Float] = []  // how loud each turn was
    var lastLoudest: Float = -90  // and the last one, beside whatever sound
    var live = "", level = 0, tick = 0, asked = -1.0, sounding = false
    /// The turn began over Wright's voice, so its words may be Wright's own; what it has turned out to be so far.
    var over = false, begun = false, speech = false, meant = CutIn.Meaning.nothing
    /// What Studio itself says while it waits for a "no", and which wait that was.
    var aside = "", asideOf: Int?, lastAside = "", soundedAt = 0.0
    /// `CutIn.meaning`, but in such a wait Studio's own "no" and "stop" are told from the owner's.
    func meaning(_ text: String, _ h: Hearing) -> CutIn.Meaning {
      let plain = CutIn.meaning(text, own: mouth.words, sure: speech && h.knowsEcho)
      guard !aside.isEmpty else { return plain }
      if CutIn.isAside(text, aside) { return h.somethingSounded && plain == .stop ? .stop : CutIn.tokens(text).isEmpty ? .nothing : .own }
      return plain == .own ? .words : plain
    }
    /// Whether the reader's words are somebody's though no sound went with them. What it writes of Studio's sentence can come late.
    func isSomebodys(_ text: String) -> Bool { !CutIn.isStray(text, !aside.isEmpty ? aside : (words.began ?? .infinity) < soundedAt ? lastAside : "", over: aside.isEmpty) }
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
      let (h, arrived) = held { (hearing, arrivedAt) }, looks = sense.heard, seen = looks.speech(since: h.began), deaf = looks.deaf(at: h.fed)
      /// Somebody spoke in this turn. Without that, the sound is a baby, a cough, music or a fan, and nothing comes of it.
      let somebody = h.hasTurn && (deaf || seen.looks >= SpeechSense.enough)
      // Other sound can go on after the owner's last word, so quiet is also no speech for a while.
      let gone = (somebody || speech) && !deaf && SpeechSense.isGone(at: h.fed, last: seen.to, since: h.since), last = gone ? min(h.lastLoud, seen.to) : h.lastLoud, quiet = h.fed - last
      /// There was other sound before or after them.
      let others = gone || seen.from > h.began
      if words.failed { return say(.failed("reader")) }
      if now() - arrived > 3 { return say(.failed("sound")) }
      let waits = watch.number != nil && h.wait == watch.number
      if !waits || asideOf != h.wait { (aside, lastAside, asideOf) = ("", "", waits ? h.wait : nil) }
      if waits, mouth.loudness != nil { let words = mouth.ownWords; if wordCount(words) > 0 { (aside, lastAside) = (words, words) } }
      // Every word counts for `watch`, also one too soft to be a turn, or beside a fan.
      if !somebody, !speech, isSomebodys(words.text) { watch.unsure(.word) }
      if h.somethingSounded, h.wait == watch.number { watch.unsure(.sound) }
      let owners = somebody && !(begun ? over : mouth.loudness != nil) ? h.loudest : lastLoudest
      if h.needed > owners - Watch.softer { watch.unsure(.room) }
      watch.echo(tooLoud: h.echo > owners - Watch.softer)
      if watch.drowned, mouth.loudness != nil { watch.unsure(.room) }
      if !h.hasTurn || (!somebody && !speech && h.fed - h.began >= SpeechSense.toKnow), watch.due() {
        await words.settle(lastSound: h.fed)
        // Somebody began meanwhile, and that goes first.
        if held({ hearing.hasTurn }) == h.hasTurn {
          let h = held { hearing }
          if isSomebodys(words.text) { watch.unsure(.word) }
          if h.somethingSounded, h.wait == watch.number { watch.unsure(.sound) }
          let why = watch.reasons
          if let answer = watch.answer() {
            held { hearing.watched() }
            say(answer)
            if case .watched(_, let ok) = answer { stretch?(ok, why, h.mostSounded, h.loudestSounded, h.needed) }
          }
        }
        continue
      }
      tick += 1
      if tick % 4 == 0, h.level != level { level = h.level; say(.level(level)) }
      // Wright doesn't begin while the owner is in the middle of something.
      mouth.hold(somebody ? quiet < 1 || !live.isEmpty : h.hasTurn && h.fed - h.began < SpeechSense.toKnow)
      let wasSounding = sounding
      sounding = mouth.loudness != nil
      // In a quiet the reader makes up words, now and then the last "stop" again. From before the voice, none is about it.
      if sounding, !wasSounding, !h.hasTurn { words.clear() }
      // Studio's sentence is over: what is written from here on is somebody's.
      if sounding { soundedAt = h.fed } else if !aside.isEmpty, !(h.hasTurn && over) { words.forget(before: soundedAt); aside = "" }
      guard h.hasTurn else {
        // Said too softly to stand out from the voice, but the words are there.
        if sounding, meaning(words.text, h) == .stop { end(.stop); say(.noise); newTurn() }
        continue
      }
      // A baby can begin before Wright and go on after it, so this is settled only once somebody speaks.
      if !begun || (!somebody && !speech && meant == .nothing) { begun = true; over = sounding || (waits && !aside.isEmpty && h.began > h.watchedFrom && h.began < soundedAt) }
      // A word's time can be a little early. Over the voice, what came before is Wright's own.
      let from = max(h.began - (over ? 0 : 0.3), somebody && !deaf ? seen.from : h.fed - Self.mayBeTheirs)
      words.forget(before: from)
      let text = words.text
      if over, meant == .nothing {
        switch meaning(text, h) {
        case .stop: end(.stop)
        case .words where somebody: end(.words)
        default:
          if looks.run >= 2, h.quiet < 0.2, !h.steady, speech || !h.isOwn {
              speech = true; mouth.low(true)
              // Somebody spoke over what Studio says while it waits for a "no". Whatever is understood of it, it isn't a yes.
              if waits { watch.unsure(.word) }
            }
          if speech, h.fed - h.began >= Self.speechToPause { mouth.pause() }
          if h.quiet > 0.4, !mouth.paused { mouth.low(false) }
        }
      }
      if !over || meant == .words, somebody, text != live, wordCount(text) > 0, !CutIn.isBabble(CutIn.tokens(text)) { live = text; held { hearing.passedOn(CutIn.tokens(text), turn: false) }; say(.live(over ? CutIn.withoutEcho(text, own: mouth.words) : text)) }
      guard quiet >= Hearing.quietToAsk else { continue }
      // Beside other sound the reader can need longer for a word, and asked too early it gives none.
      if somebody, !over, text.isEmpty, h.quiet < quiet, quiet < Hearing.quietToEnd { continue }
      // Studio had the phrase before its turn was over, and goes on with it.
      if quiet < Hearing.quietToEnd, !(waits && h.watchedFrom > h.began), somebody, !over || meant == .words {
        if abs(asked - last) < 0.01 { continue }
        asked = last
        if check.ask(others ? h.forCheck(from: from, to: last) : h.forCheck) <= 0.5 { if !live.isEmpty { say(.thinking) }; continue }
      }
      await words.settle(lastSound: last)
      if held({ hearing.lastLoud }) > h.lastLoud + 0.15, !gone || sense.heard.short.last ?? 0 > h.fed { continue }  // still talking: one longer turn
      if !somebody { held { nobody += 1 } }
      let whole = deaf || !others || (over && meant != .words) ? words.text : Self.theirs(words.text(where: looks.near), of: words.text)
      if over, meant == .nothing {
        var how = meaning(whole, h)
        // One word nobody planned for, said over the voice, is a misheard "stop" far more often than a question.
        if how == .word { how = speech ? .stop : .nothing }
        if how == .words, !somebody { how = .nothing }
        if how == .stop || how == .words { end(how) } else {
          note?("heard \(whole), \(how), speech \(speech), paused \(mouth.paused), knows \(h.knowsEcho)")
          // "Mm-hm", or only its own echo: Wright goes on. When somebody did speak and no word was understood it stays quiet: a
          // missed "stop" must not start it again.
          let echo = !aside.isEmpty ? !speech && !h.somethingSounded && CutIn.isStray(whole, aside) : how == .own && (!h.knowsEcho || !h.clear)
          if echo { held { hearing.wasEcho() } }
          if how != .listening, !echo, mouth.paused { if let n = mouth.answer { mouth.hush(n: n) } } else { mouth.resume() }
          if !echo, speech || somebody || (how != .own && wordCount(whole) > 0) { watch.unsure(.word) }
          say(.noise); newTurn()
          continue
        }
      }
      // A "stop" counts sooner than anything else: one look is enough.
      guard over || somebody || (seen.looks > 0 && CutIn.isStop(CutIn.tokens(whole))) else { if seen.looks > 0 || wordCount(whole) > 0 { watch.unsure(.word) }; say(.noise); newTurn(); continue }
      let turn = Self.turn(over ? CutIn.withoutEcho(whole, own: mouth.words) : whole, stopped: meant == .stop)
      if case .turn = turn, meant != .stop {
        // Beside other sound, how loud somebody was isn't known.
        let faint = !others && !over && Self.isFaint(h.loudest, before: loud)
        if faint || others { say(.about(faint: faint, noise: others)) }
        if !others, !over { loud.append(h.loudest) }
      }
      // Words that are left out of the turn may be somebody's, too.
      if turn == .noise || wordCount(whole) < wordCount(words.text) { watch.unsure(.word) }
      if case .turn(let text) = turn { lastLoudest = h.loudest; held { hearing.passedOn(CutIn.tokens(text), turn: true) } }
      say(turn)
      newTurn()
    }
  }

  /// The owner's words without a baby's between them. A yes goes on with everything that was heard around it: leaving a word
  /// out must never make a plain yes of something else. A word's time can be off, so when none is left all of them count.
  static func theirs(_ words: String, of all: String) -> String {
    if wordCount(words) == 0 { return all }
    return " \(CutIn.tokens(words).joined(separator: " ")) ".range(of: " (yes|yeah|yep|yup|go ahead|do it) ", options: .regularExpression) == nil ? words : all
  }

  /// What to pass on. After a "stop", words of Wright's own before it are left out, and a "stop" that the settled text spells in
  /// another way is still only "stop".
  static func turn(_ whole: String, stopped: Bool) -> Said {
    if stopped {
      if let at = whole.range(of: "\\bstop\\b", options: [.regularExpression, .caseInsensitive]) { return .turn(String(whole[at.lowerBound...])) }
      if wordCount(whole) < 3 { return .turn("Stop") }
    }
    return wordCount(whole) == 0 || CutIn.isBabble(CutIn.tokens(whole)) ? .noise : .turn(whole)
  }
}
