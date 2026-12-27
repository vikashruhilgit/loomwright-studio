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
  private var leaks = [Float](repeating: -30, count: 100), leakAt = 0, leak: Float = -30, mostOver: Float = -90, softest: Float = 0, loudest: Float = -90
  /// Enough of its own voice was heard to know how it sounds here, so what stands out from it is somebody.
  private(set) var knowsEcho = false
  /// This much louder than the voice's own echo is somebody else.
  static let overEcho: Float = 10
  private var recent: [Float] = [], quietRun = 0, floor: Float = -60, rest: [Float] = []

  var quiet: Double { fed - lastLoud }
  var hasTurn: Bool { loudFor >= Self.shortest }
  var forCheck: [Float] { Array(recent.dropLast(max(0, quietRun - Self.quietForCheck))) }

  mutating func newTurn() { recent.removeAll(keepingCapacity: true); loudFor = 0; mostOver = -90 }
  /// A fan or a machine: this turn's sound has hardly changed. Somebody's voice rises and falls.
  var steady: Bool { loudest - softest < 4 }
  /// What was taken for the owner turned out to be Wright's own voice: it comes back louder than thought.
  mutating func wasEcho() { if mostOver > -90 { leaks = leaks.map { max($0, mostOver) }; leak = mostOver; knowsEcho = true } }

  /// `voice` is how loud Wright's own voice may be in the room now (`Mouth.loudness`), nil when it is silent. Sound that its
  /// echo explains counts as quiet.
  mutating func hear(_ sound: [Float], voice: Float? = nil) {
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
      var least = max(floor + 12, -52)
      if let voice {
        least = max(least, voice + leak + Self.overEcho)
        if db > least { mostOver = max(mostOver, db - voice) } else if loudFor == 0 || quiet > 0.3 {
          // Most of it, not the loudest: the soft first moments of somebody's word are in here too.
          leaks[leakAt] = db - voice; leakAt = (leakAt + 1) % leaks.count
          leak = leaks.sorted()[90]
          if leakAt == 0 { knowsEcho = true }
        }
      }
      if db > least {
        if !hasTurn, quiet > 1 { loudFor = 0 }  // a click a while ago is not the start of this
        if loudFor == 0 { began = fed; softest = 0; loudest = -90 }
        softest = min(softest, db); loudest = max(loudest, db)
        quietRun = 0; loudFor += 0.02; lastLoud = fed
        level = min(5, max(1, Int((db + 55) / 7)))
      } else { quietRun += step; level = 0 }
    }
    rest.removeFirst(at)
  }
}
