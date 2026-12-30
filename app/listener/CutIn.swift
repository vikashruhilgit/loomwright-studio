import AVFoundation
import SoundAnalysis

/// What the words heard while Wright speaks mean. The words are the owner's, or Wright's own coming back.
enum CutIn {
  /// What can stand around "stop" without making it anything else: `AROUND` in `app/src/shell/talk.ts`. Both are tested with
  /// `tests/stop-cases.json`.
  private static let around = Set("stop stopp please okay ok wright right now it that this talking speaking there no wait enough hey just can you could dont do not thanks thank".split(separator: " ").map(String.init))
  /// Said to show one is listening, not to say something.
  private static let listening = Set("yeah yes yep yup mm mmm mhm hm hmm huh uh um ah oh ok okay right sure i see".split(separator: " ").map(String.init))
  /// These end the voice by themselves; any other word needs a second one beside it.
  private static let alone = Set(["wait", "no", "hold", "sorry", "wright", "mute"])

  /// Words somebody refuses with, beside those.
  private static let refusing = Set("stop dont not nope nah never cancel leave hang wrong moment end finish".split(separator: " ").map(String.init))

  static func tokens(_ s: String) -> [String] {
    s.lowercased().replacingOccurrences(of: "['’]", with: "", options: .regularExpression).split { !$0.isLetter && !$0.isNumber }.map(String.init)
  }
  static func isStop(_ words: [String]) -> Bool {
    guard words.contains("stop"), words.allSatisfy(around.contains) else { return false }
    return !zip(words, words.dropFirst()).contains { ["dont", "not", "do"].contains($0) && $1 == "stop" }
  }
  /// Sounds people make while they think or laugh. "Mm-hm" and "uh-huh" are answers.
  private static let fillers = Set("um umm uh uhh er erm hm hmm mm mmm ah ahh oh ooh eh huh ha hah haha hahaha heh hehe".split(separator: " ").map(String.init))
  /// Words somebody means when they say them again and again.
  private static let meant = Set("stop yes yeah yep no nope wait ok okay go please hey hello hi thanks sorry right sure wright zero one two three four five six seven eight nine ten".split(separator: " ").map(String.init))
  /// Whether it is only one sound again and again, or only sounds of thinking: a baby as the speech reader writes it ("yum yum
  /// yum", "Black, black, black"), or nobody's sentence.
  static func isBabble(_ words: [String]) -> Bool {
    guard !words.isEmpty, !words.contains(where: { meant.contains($0) || $0.contains(where: \.isNumber) }) else { return false }
    if words.allSatisfy(fillers.contains) { return words != ["uh", "huh"] && words != ["mm", "hm"] }
    let kinds = Set(words).count
    if words.count >= 3 && kinds == 1 || words.count >= 4 && kinds == 2 && words.allSatisfy({ $0.count <= 4 }) { return true }
    return kinds == 1 && words[0].range(of: "^([a-z]{2,3})\\1{2,}$", options: .regularExpression) != nil
  }
  enum Meaning { case nothing, own, listening, stop, word, words }
  /// `heard` against the answer being spoken. Words that are in the answer are taken for its echo, except a plain "stop".
  /// `sure` is that somebody did speak over it.
  static func meaning(_ heard: String, own answer: String, sure: Bool = false) -> Meaning {
    let all = tokens(heard), own = Set(tokens(answer))
    if all.isEmpty || isBabble(all) { return .nothing }
    if isStop(all) { return .stop }
    let new = all.filter { !own.contains($0) }
    // "Stop" between words of its own counts, unless the answer itself has a word that sounds like it.
    if isStop(new) || (sure && new.contains("stop") && new.count <= 3), !own.contains(where: { $0.hasPrefix("stop") || ["top", "shop", "step", "stock"].contains($0) }) { return .stop }
    if new.isEmpty { return .own }
    let said = new.filter { !listening.contains($0) }
    if said.isEmpty { return .listening }
    // Its own words coming back can be misheard, a few of them. What the owner says is mostly new.
    if new.count * 2 < all.count { return listening.contains(all[all.count - 1]) ? .listening : .own }
    return said.count >= 2 || said.contains(where: alone.contains) ? .words : .word
  }
  /// Whether `heard` is Studio's own sentence coming back while the owner can stop an email (D243), or nothing. That sentence has
  /// "no" and "stop" in it, so its words count as its own only as a piece of it: two or more in its order. Some may be misheard.
  static func isAside(_ heard: String, _ sentence: String) -> Bool { isPiece(heard, sentence) { all, wrong in all >= 4 ? wrong * 3 <= all : all == 3 && wrong == 0 } }
  private static func isPiece(_ heard: String, _ sentence: String, _ enough: (_ all: Int, _ wrong: Int) -> Bool) -> Bool {
    let all = tokens(heard), own = tokens(sentence)
    if all.isEmpty { return true }
    if all.count == 1 { return own.contains(all[0]) && !alone.contains(all[0]) && all[0] != "stop" }
    if " \(own.joined(separator: " ")) ".contains(" \(all.joined(separator: " ")) ") { return true }
    // The rest in the sentence's order, with a few of them misheard. A word somebody refuses with has to follow the
    // word before it there.
    var at = 0, wrong = 0
    for word in all {
      let ends = alone.contains(word) || refusing.contains(word)
      if ends, at == 0 || at == own.count || own[at] != word { return false }
      if let k = own[at...].firstIndex(of: word) { at = k + 1 } else { wrong += 1 }
    }
    return enough(all.count, wrong)
  }
  /// Whether words that no sound went with may be left alone while Studio says that sentence: a piece of it, or one or two that the
  /// reader made of the little that comes back. Never one that somebody stops it with. `over`: the sentence is, so its own "no" and
  /// "stop" are, too, but for a longer piece of it that is written late.
  static func isStray(_ heard: String, _ sentence: String, over: Bool = false) -> Bool {
    let all = tokens(heard), refuses = all.contains { alone.contains($0) || refusing.contains($0) }
    if over, refuses, all.count <= 3 { return false }
    // No sound but its own went with these, so more of them may be misheard.
    return isPiece(heard, sentence) { all, wrong in all >= 3 && wrong * 5 <= all * 2 } || (!sentence.isEmpty && all.count <= 2 && !refuses)
  }
  /// `heard` without the answer's own words at its start: three or more in the answer's order, or fewer that
  /// end a sentence, with something after them.
  static func withoutEcho(_ heard: String, own answer: String) -> String {
    let parts = heard.split(whereSeparator: \.isWhitespace), all = parts.map { tokens(String($0)).joined() }, own = " " + tokens(answer).joined(separator: " ") + " "
    let same = (0...all.count).last { $0 == 0 || own.contains(" " + all.prefix($0).joined(separator: " ") + " ") } ?? 0
    let closed = same > 0 && ".?!".contains(parts[same - 1].last!)
    return (same >= 3 || closed) && same < all.count ? parts.dropFirst(same).joined(separator: " ") : heard
  }
}

/// Whether a sound is somebody speaking: macOS's own sound classifier, on this Mac, all through a talk. A baby, a cough, chewing,
/// music, typing or a fan is not. Ten times a second it looks at the last second, which says whether it is speech, and at the
/// last half, which says when. Its time is the sound's, as in `Hearing`.
final class SpeechSense: NSObject, SNResultsObserving, @unchecked Sendable {
  /// A sound that is one of these more than it is speech is a baby.
  private static let baby = ["babble", "baby_crying", "crying_sobbing", "baby_laughter"]
  /// What it has heard, by the time each look ended.
  struct Looks {
    /// The looks at half a second that say speech, and those at a whole second.
    private(set) var short: [Double] = [], long: [Double] = [], newest = 0.0
    /// How many of the newest short looks say speech, with none between that doesn't.
    private(set) var run = 0
    private var likely = false
    mutating func short(_ end: Double, speech: Double, baby: Double) {
      let yes = speech > 0.5 && baby < speech && likely
      newest = end; run = yes ? run + 1 : 0
      if yes { short.append(end) }
      if let first = short.first, end - first > 90 { short.removeFirst() }
    }
    /// Somebody scored 0.4 and more, also beside a baby as loud as they were; a made-up baby and music 0.27 at most.
    mutating func long(_ end: Double, speech: Double) {
      likely = speech > 0.3
      if speech > 0.4 { long.append(end) }
      if let first = long.first, end - first > 90 { long.removeFirst() }
    }
    /// It isn't working, so what it doesn't say counts for nothing.
    func deaf(at time: Double) -> Bool { time - newest > 1.5 }
    /// Somebody spoke since `began`: how many looks say so, and from when to when, about.
    func speech(since began: Double) -> (looks: Int, from: Double, to: Double) {
      // A look at a whole second still has the end of the turn before in it.
      let l = long.drop { $0 <= began + 0.15 }, s = short.drop { $0 <= began }
      guard let first = [l.first, s.first].compactMap({ $0 }).min() else { return (0, began, began) }
      return (l.count, first - 1, max((l.last ?? 0) - 0.8, (s.last ?? 0) - 0.25))
    }
    /// Whether somebody was speaking around the end of a word, or in a stretch of them.
    func near(_ from: Double, _ to: Double) -> Bool { short.contains { $0 > from - 0.2 && $0 < to + 0.6 } || long.contains { $0 > from && $0 < to + 0.6 } }
  }
  /// Whether nobody speaks any more at `time`, whatever else goes on. A sound that began a moment ago may be somebody it hasn't
  /// heard yet.
  static func isGone(at time: Double, last: Double, since: Double) -> Bool { time - last >= gone && time - since >= toKnow }
  /// It knows within this long whether a sound is somebody.
  static let toKnow = 0.6
  /// This many long looks are somebody. A single "yes" gives more.
  static let enough = 2
  /// No speech for this long is the end of it, whatever else goes on. Inside a sentence the longest was 0.7 s.
  static let gone = 1.2

  private let lock = NSLock(), q = DispatchQueue(label: "sense")
  private var analyzer: SNAudioStreamAnalyzer?, at: AVAudioFramePosition = 0
  private var looks = Looks()
  var heard: Looks { lock.withLock { looks } }

  func hear(_ b: AVAudioPCMBuffer) {
    q.async { [self] in
      if analyzer == nil {
        let a = SNAudioStreamAnalyzer(format: b.format)
        for window in [1, 0.5] {
          guard let request = try? SNClassifySoundRequest(classifierIdentifier: .version1) else { return }
          request.windowDuration = CMTime(seconds: window, preferredTimescale: 16000)
          request.overlapFactor = 1 - 0.1 / window
          guard (try? a.add(request, withObserver: self)) != nil else { return }
        }
        analyzer = a
      }
      analyzer?.analyze(b, atAudioFramePosition: at)
      at += AVAudioFramePosition(b.frameLength)
    }
  }
  func request(_ request: any SNRequest, didProduce result: any SNResult) {
    guard let r = result as? SNClassificationResult else { return }
    let much = { (name: String) in r.classification(forIdentifier: name)?.confidence ?? 0 }, end = r.timeRange.end.seconds
    lock.withLock {
      if r.timeRange.duration.seconds > 0.75 { looks.long(end, speech: much("speech")) } else { looks.short(end, speech: much("speech"), baby: Self.baby.map(much).max() ?? 0) }
    }
  }
}
