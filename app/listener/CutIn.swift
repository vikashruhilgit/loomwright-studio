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
  private static let alone = Set(["wait", "no", "hold", "sorry", "wright"])

  static func tokens(_ s: String) -> [String] {
    s.lowercased().replacingOccurrences(of: "['’]", with: "", options: .regularExpression).split { !$0.isLetter && !$0.isNumber }.map(String.init)
  }
  static func isStop(_ words: [String]) -> Bool {
    guard words.contains("stop"), words.allSatisfy(around.contains) else { return false }
    return !zip(words, words.dropFirst()).contains { ["dont", "not", "do"].contains($0) && $1 == "stop" }
  }
  enum Meaning { case nothing, own, listening, stop, word, words }
  /// `heard` against the answer being spoken. Words that are in the answer are taken for its echo, except a plain "stop".
  /// `sure` is that somebody did speak over it.
  static func meaning(_ heard: String, own answer: String, sure: Bool = false) -> Meaning {
    let all = tokens(heard), own = Set(tokens(answer))
    if all.isEmpty { return .nothing }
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
  /// `heard` without the answer's own words at its start: three or more in the answer's order, or fewer that
  /// end a sentence, with something after them.
  static func withoutEcho(_ heard: String, own answer: String) -> String {
    let parts = heard.split(whereSeparator: \.isWhitespace), all = parts.map { tokens(String($0)).joined() }, own = " " + tokens(answer).joined(separator: " ") + " "
    let same = (0...all.count).last { $0 == 0 || own.contains(" " + all.prefix($0).joined(separator: " ") + " ") } ?? 0
    let closed = same > 0 && ".?!".contains(parts[same - 1].last!)
    return (same >= 3 || closed) && same < all.count ? parts.dropFirst(same).joined(separator: " ") : heard
  }
}

/// Whether a sound is somebody speaking: macOS's own sound classifier, on this Mac. A cough, typing or a fan is not. It is asked
/// only while Wright speaks.
final class SpeechSense: NSObject, SNResultsObserving, @unchecked Sendable {
  private let lock = NSLock(), q = DispatchQueue(label: "sense")
  private var analyzer: SNAudioStreamAnalyzer?, at: AVAudioFramePosition = 0, run = 0

  /// How many looks in a row, 0.1 s apart, say speech.
  var sure: Int { lock.withLock { run } }

  func hear(_ b: AVAudioPCMBuffer) {
    q.async { [self] in
      if analyzer == nil {
        guard let request = try? SNClassifySoundRequest(classifierIdentifier: .version1) else { return }
        request.windowDuration = CMTime(seconds: 0.5, preferredTimescale: 16000)
        request.overlapFactor = 0.8
        let a = SNAudioStreamAnalyzer(format: b.format)
        guard (try? a.add(request, withObserver: self)) != nil else { return }
        analyzer = a
      }
      analyzer?.analyze(b, atAudioFramePosition: at)
      at += AVAudioFramePosition(b.frameLength)
    }
  }
  func request(_ request: any SNRequest, didProduce result: any SNResult) {
    guard let r = result as? SNClassificationResult else { return }
    let speech = r.classification(forIdentifier: "speech")?.confidence ?? 0
    lock.withLock { run = speech > 0.5 ? run + 1 : 0 }
  }
  func forget() { lock.withLock { run = 0 } }
}
