import Accelerate
import Foundation

/// What the sound itself says about a turn: when it began, how long it has been quiet, and the last 8 seconds for the
/// finish check. Time is counted in sound, not on the clock. Sound stays in memory and is dropped after each turn.
struct Hearing {
  static let rate = 16000
  /// A turn may be over after this much quiet; then the finish check is asked.
  static let quietToAsk = 0.7
  /// Quiet that ends a turn whatever the finish check said.
  static let quietToEnd = 4.7
  /// Shorter sounds are clicks, not words.
  static let shortest = 0.12
  /// With more quiet than this at the end, the finish check calls almost everything finished (31 of 48 cut-off
  /// sentences noticed with 0.2 s, 8 of 48 with 0.7 s).
  static let quietForCheck = 3200

  private(set) var fed = 0.0, began = 0.0, lastLoud = 0.0, loudFor = 0.0, level = 0
  /// How much of Wright's own voice comes back through the microphone, in dB against how loud it is played: the last two
  /// seconds of it, sorted out in `leak`. It starts at a guess for echo removal that works.
  /// `usual` is the same without `wasEcho`, which one burst is enough for.
  private var leaks = [Float](repeating: -30, count: 100), usual = [Float](repeating: -30, count: 100), leakAt = 0, leak: Float = -30, mostOver: Float = -90, softest: Float = 0
  /// The loudest 20 ms of this turn, in dB.
  private(set) var loudest: Float = -90
  /// Enough of its own voice was heard to know how it sounds here, so what stands out from it is somebody.
  private(set) var knowsEcho = false
  /// This much louder than the voice's own echo is somebody else.
  static let overEcho: Float = 10
  /// Echo removal leaves nothing most of the time and lets short bursts of the voice through, up to about this much of it.
  /// Sound over the voice that such a burst explains counts only when it lasts like a word, with no gap to speak of.
  static let burstLeak: Float = -30
  static let shortestFaint = 0.19, gapFaint = 0.1
  /// How much a piece of sound is what Wright's voice just played, 0 to 1. Set once, by the listener.
  var likeOwn: (([Float]) -> Float)?
  /// Measured on made-up voices in made-up rooms: its own scores 0.8 to 0.9 where the speaker is near the microphone, as in a
  /// Mac, and somebody else's is over this once in 300.
  static let own: Float = 0.5
  /// How many bursts of its own voice were known for that.
  private(set) var bursts = 0
  /// The sound over the voice that no burst explains: how long, and since when. Without the voice all sound is clear.
  private var clearFor = 0.0, clearBegan = 0.0
  private var recent: [Float] = [], quietRun = 0, floor: Float = -60, rest: [Float] = []

  /// When the sound that goes on now began, after 0.3 s of quiet or more.
  private(set) var since = 0.0
  var quiet: Double { fed - lastLoud }
  var hasTurn: Bool { clear || loudFor >= Self.shortestFaint }
  /// Louder than a burst of Wright's own voice.
  var clear: Bool { clearFor >= Self.shortest }
  var forCheck: [Float] { Array(recent.dropLast(max(0, quietRun - Self.quietForCheck))) }
  /// The same for speech with other sound around it: only what is between these times, and a little quiet's worth after.
  func forCheck(from: Double, to: Double) -> [Float] {
    let after = Int((fed - to) * Double(Self.rate)) - Self.quietForCheck, all = Int((fed - from) * Double(Self.rate))
    return Array(recent.suffix(max(0, all)).dropLast(max(0, after, quietRun - Self.quietForCheck)))
  }

  /// Whether the sound just now is what Wright's voice just played, asked of more of it than when it began to count. Of that
  /// much, its own long bursts score 0.47 and more, and a "stop" among bursts 0.22 at most.
  var isOwn: Bool { likeOwn.map { $0(Array(recent.suffix(Int(0.3 * Double(Self.rate))))) > 0.35 } ?? false }

  /// How loud a sound has to be now to count, in dB.
  var needed: Float { max(floor + 12, -52) }

  /// While Studio waits for a "no" (D243) all sound is measured, whatever turn it is in, since the reader may write nothing for a
  /// word. As much sound as a short word has is enough, also when nobody spoke it. Echo removal can leave a word in pieces, so
  /// they are added up, over no longer a gap than a turn's own: what is dropped as nobody speaking was always noticed here.
  /// Studio says a sentence in that time, too, and what comes back of it is nobody. How loud a sound is doesn't tell, since bursts
  /// of its own can be as loud as a soft word, so sound over it (`beside`) is compared with what was just played.
  private var watching = false, sounded = 0.0, silent = 0.0, beside = 0.0
  /// How much of the last 0.3 s is that sentence before it counts as its own: `isOwn`'s measure.
  static let ownBeside: Float = 0.35
  /// The same for the last 0.15 s with the hiss taken out, which hides a soft burst. Of 2320 made-up "no", "stop" and "wait" of
  /// eight voices none was over this so often that it was lost.
  static let ownSmooth: Float = 0.55
  var likeOwnSmooth: (([Float]) -> Float)?
  /// Sound that isn't the sentence, and since when. It counts once that still holds this much later: in its first moment a burst
  /// is hard to know.
  private var other = 0.0, otherFrom = 0.0
  static let toBeSure = 0.06
  /// How loud Studio's own voice comes back now, about, in dB: not its bursts, which are too short to hide a word.
  var echo: Float { mostVoice + usual.sorted()[usual.count / 2] }
  private var mostVoice: Float = -90
  /// When `watch` was called.
  private(set) var watchedFrom = 0.0
  /// There was such a sound since `watch`, or between the phrase and it.
  private(set) var somethingSounded = false
  /// Since `watch`: the most sound there was together, in seconds, and the loudest 20 ms, in dB.
  private(set) var mostSounded = 0.0, loudestSounded: Float = -90
  static let likeAWord = 0.1, gap = 1.0
  /// Which wait that was, so the last one's sound isn't taken for this one's.
  private(set) var wait = -1
  /// Whether there was sound, 20 ms at a time, for the last half minute.
  private var trace: [Bool] = []
  /// Words of this turn were passed on, and when the last turn that was passed on began.
  private var hasWords = false, saidFrom = 0.0, newest: [String] = [], newestAt = 0.0
  /// A word that begins as the reader is asked to settle the phrase can be lost to it (`quietToAsk`), so sound this long after the
  /// phrase counts, whatever turn it is in. Within the phrase a pause is shorter.
  static let apart = 0.6
  /// These words may be the phrase. Once they are all there, no later sound is a part of them.
  mutating func passedOn(_ words: [String], turn: Bool) {
    if words != newest || !hasWords { (newest, newestAt) = (words, fed) }
    if turn { saidFrom = began } else { hasWords = true }
  }
  /// Seconds of sound since the phrase, which is in this turn when that has words, and else in the last one that was passed on.
  private var sincePhrase: Double {
    let first = max(0, trace.count - Int((fed - (hasWords ? began : saidFrom)) / 0.02) - 1)
    let complete = trace.count - Int((fed - newestAt) / 0.02) + 5  // 0.1 s for the end of the last word
    var end: Int?, piece = 0, gap = 0, after = 0, all = 0
    for k in first..<max(first, trace.count) {
      guard trace[k] else { gap += 1; continue }
      if gap > 3 { piece = 0 }
      gap = 0; piece += 1; all += 1
      // A click after the phrase is not its end.
      if k > complete { after += 1 } else if let end, k - end >= Int(Self.apart / 0.02) { after += 1 } else if piece >= 4 { end = k }
    }
    return Double(end == nil ? all : after) * 0.02
  }
  /// Studio waits from here on.
  mutating func watch(_ n: Int = 0) {
    (wait, watching, sounded, beside, other, silent, somethingSounded, mostSounded, loudestSounded, watchedFrom) = (n, true, sincePhrase, 0, 0, quiet, false, 0, -90, fed)
    count { false }
  }
  mutating func watched() { (watching, somethingSounded) = (false, false) }
  /// `voice`: Studio may be heard now. `own`: whether what was heard until now is Studio.
  private mutating func measure(_ db: Float, voice: Bool, own: () -> Bool) {
    if db > needed { silent = 0; if voice { beside += 0.02 } else { sounded += 0.02 } } else { silent += 0.02; if silent > Self.gap { (sounded, beside, other) = (0, 0, 0) } }
    if !voice { loudestSounded = max(loudestSounded, db) }
    count(own)
  }
  private mutating func count(_ own: () -> Bool) {
    if beside > 0, sounded + other + beside > Self.likeAWord {
      if own() { other = 0 } else {
        if other == 0 { otherFrom = fed }
        other += beside
      }
      beside = 0
    }
    // A piece of sound that quiet has ended is judged by itself, however short, and what it was stays: the sentence going on
    // must not take a word or a key before it with it.
    if silent > Self.toBeSure - 0.01, beside + other > 0 {
      if beside == 0 || !own() { sounded += beside + other }
      (beside, other) = (0, 0)
    }
    if other > 0, fed - otherFrom > Self.toBeSure - 0.01 { sounded += other; other = 0 }
    mostSounded = max(mostSounded, sounded)
    if sounded > Self.likeAWord { somethingSounded = true }
  }
  /// Everything that the two notes of Studio's own tone can be in 20 ms, also while they grow or fade: each part at right angles
  /// to the others, and as long as one.
  private static let ofTone: [[Float]] = {
    let count = rate / 50
    var parts: [[Double]] = []
    for power in 0..<2 { for hz in Mouth.notes { for turn in [0, Double.pi / 2] {
      var x = (0..<count).map { k in pow(2 * Double(k) / Double(count) - 1, Double(power)) * sin(2 * Double.pi * hz * Double(k) / Double(rate) + turn) }
      for _ in 0..<2 { for p in parts { let much = vDSP.dot(x, p); for k in x.indices { x[k] -= much * p[k] } } }
      let long = vDSP.sumOfSquares(x).squareRoot()
      parts.append(x.map { $0 / long })
    } } }
    return parts.map { $0.map(Float.init) }
  }()
  /// How loud 20 ms are without that tone, in dB. What somebody says beside it is left.
  private static func withoutTone(_ part: ArraySlice<Float>) -> Float {
    let x = Array(part), all = vDSP.sumOfSquares(x), tone = ofTone.reduce(Float(0)) { let much = vDSP.dot(x, $1); return $0 + much * much }
    return 10 * log10(max((all - tone) / Float(x.count), 1e-9))
  }

  mutating func newTurn() { recent.removeAll(keepingCapacity: true); loudFor = 0; clearFor = 0; mostOver = -90; hasWords = false }
  /// A fan or a machine: this turn's sound has hardly changed. Somebody's voice rises and falls.
  var steady: Bool { loudest - softest < 4 }
  /// What was taken for the owner turned out to be Wright's own voice: it comes back louder than thought.
  mutating func wasEcho() { if mostOver > -90 { leaks = leaks.map { max($0, mostOver) }; leak = mostOver; knowsEcho = true } }

  /// `voice` is how loud Wright's own voice may be in the room now (`Mouth.loudness`), nil when it is silent. Sound that its
  /// echo explains counts as quiet.
  mutating func hear(_ sound: [Float], voice: Float? = nil, ringing: Bool = false) {
    recent += sound
    if recent.count > 8 * Self.rate { recent.removeFirst(recent.count - 8 * Self.rate) }
    rest += sound
    let step = Self.rate / 50  // 20 ms at a time
    var at = 0
    while at + step <= rest.count {
      let part = rest[at..<(at + step)]
      at += step
      fed += 0.02
      let db = 10 * log10(max(part.reduce(0) { $0 + $1 * $1 } / Float(step), 1e-9))
      floor = db < floor ? db : min(floor + 0.02, -35)  // follows the room: down at once, up 1 dB a second
      var least = needed, clearly = least
      if let voice {
        mostVoice = max(mostVoice, voice)
        least = max(least, voice + leak + Self.overEcho)
        clearly = max(least, voice + Self.burstLeak + Self.overEcho)
        if db > least { mostOver = max(mostOver, db - voice) } else if loudFor == 0 || quiet > 0.3 {
          // Most of it, not the loudest: the soft first moments of somebody's word are in here too.
          leaks[leakAt] = db - voice; usual[leakAt] = db - voice; leakAt = (leakAt + 1) % leaks.count
          leak = leaks.sorted()[90]
          if leakAt == 0 { knowsEcho = true }
        }
      }
      trace.append(db > least)
      if trace.count > 3000 { trace.removeFirst(1500) }
      if watching {
        let end = recent.count - (rest.count - at), last = recent[max(0, end - Int(0.3 * Double(Self.rate)))..<max(0, end)], likeOwn = likeOwn, likeOwnSmooth = likeOwnSmooth
        measure(ringing ? Self.withoutTone(part) : db, voice: voice != nil) { (likeOwn?(Array(last)) ?? 0) > Self.ownBeside || (likeOwnSmooth?(Array(last.suffix(Int(0.15 * Double(Self.rate))))) ?? 0) > Self.ownSmooth }
      }
      if db > least {
        let counted = hasTurn
        if quiet > 0.3 { since = fed }
        if !hasTurn {  // a click or a burst a while ago is not the start of this
          if quiet > 1 { clearFor = 0 }
          if quiet > (voice == nil ? 1 : Self.gapFaint) { loudFor = 0 }
        }
        if loudFor == 0 { began = fed; softest = 0; loudest = -90 }
        softest = min(softest, db); loudest = max(loudest, db)
        quietRun = 0; loudFor += 0.02; lastLoud = fed
        if db > clearly {
          if clearFor == 0 { clearBegan = began }
          clearFor += 0.02
          if clear { began = min(began, clearBegan) }
        }
        // Asked once, as it begins to count. Somebody still talking counts 0.1 to 0.2 s later even when this is wrong.
        if voice != nil, !counted, hasTurn, let likeOwn {
          let end = recent.count - (rest.count - at), from = max(0, end - Int(Self.shortestFaint * Double(Self.rate)))
          if likeOwn(Array(recent[from..<end])) > Self.own { loudFor = 0; clearFor = 0; bursts += 1 }
        }
        level = min(5, max(1, Int((db + 55) / 7)))
      } else { quietRun += step; level = 0 }
    }
    rest.removeFirst(at)
  }
}

/// Each sample with the two on both sides of it: a voice stays, and hiss goes.
func smooth(_ x: [Float]) -> [Float] { x.count < 5 ? x : (2..<(x.count - 2)).map { (x[$0 - 2] + x[$0 - 1] + x[$0] + x[$0 + 1] + x[$0 + 2]) / 5 } }

/// How much `heard` is a copy of some part of `played`, from 0 to 1, whatever its loudness and however late. Both at the same
/// rate. A room and echo removal change the sound but keep most of its shape; another voice has another shape, even in the same
/// word.
func sameSound(_ heard: [Float], in played: [Float]) -> Float {
  // High sounds tell voices apart, and low ones are much the same in all: each sample less the one two before.
  let a = zip(heard.dropFirst(2), heard).map { $0 - $1 }, b = zip(played.dropFirst(2), played).map { $0 - $1 }
  guard a.count > 100, b.count >= a.count else { return 0 }
  let places = b.count - a.count + 1
  var fits = [Float](repeating: 0, count: places)
  vDSP_conv(b, 1, a, 1, &fits, 1, vDSP_Length(places), vDSP_Length(a.count))
  let whole = vDSP.sumOfSquares(a)
  var power = vDSP.sumOfSquares(b[0..<a.count]), powers = [power]
  for k in 1..<max(1, places) { power += b[k + a.count - 1] * b[k + a.count - 1] - b[k - 1] * b[k - 1]; powers.append(max(0, power)) }
  // Next to silence anything fits.
  let least = max(vDSP.maximum(powers) * 0.02, 1e-9)
  var best: Float = 0
  for k in 0..<places where powers[k] > least { best = max(best, abs(fits[k]) / (whole * powers[k]).squareRoot()) }
  return best
}
