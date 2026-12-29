import AVFoundation
import Speech

func now() -> Double { ProcessInfo.processInfo.systemUptime }
func wordCount(_ s: String) -> Int { s.split { !$0.isLetter && !$0.isNumber && $0 != "'" && $0 != "’" }.count }

/// The words of one turn, from what Apple's reader sends: live text for an open stretch of sound, replaced as it grows, then
/// the settled words of that stretch, each with its time. In a quiet the reader makes up words, such as "Yeah" or "you",
/// and puts them in one stretch with the sentence that follows, so what was before the turn is dropped word by word.
struct Heard {
  /// Each word ends at `end`. Words with no time of their own have their whole stretch's.
  private var words: [(text: String, from: Double, end: Double)] = [], open: (from: Double, to: Double, text: String)?
  /// The open stretch's text from before the turn: its live text goes on beginning with it.
  private var before = "", cut = 0.0

  private static func split(_ s: String) -> [Substring] { s.split(whereSeparator: \.isWhitespace) }
  private static func same(_ a: Substring, _ b: Substring) -> Bool { a.lowercased().filter { $0.isLetter || $0.isNumber } == b.lowercased().filter { $0.isLetter || $0.isNumber } }
  private static func tidy(_ s: String) -> String {
    split(s).joined(separator: " ").replacingOccurrences(of: "^[^\\p{L}\\p{N}]+", with: "", options: .regularExpression).trimmingCharacters(in: CharacterSet(charactersIn: " ,"))
  }
  private var live: String {
    let now = Self.split(open?.text ?? ""), old = Self.split(before)
    return now.dropFirst(zip(now, old).prefix { Self.same($0, $1) }.count).joined(separator: " ")
  }
  var text: String { Self.tidy(words.map(\.text).joined() + " " + live) }
  /// When the first of it began, about.
  var began: Double? { [words.first { wordCount($0.text) > 0 }?.from, wordCount(live) > 0 ? open?.from : nil].compactMap { $0 }.min() }
  /// The text without what came while nobody was heard speaking.
  func text(where spoken: (Double, Double) -> Bool) -> String {
    Self.tidy(words.filter { spoken($0.from, $0.end) }.map(\.text).joined() + (open.map { spoken($0.from, $0.to) } ?? false ? " " + live : ""))
  }

  mutating func live(from: Double, to: Double, _ text: String) {
    if to > cut { open = (from, to, text) } else { (open, before) = (nil, text) }
  }
  /// Each new word with its end, and `starts` with its start. The last word's end can be well into the quiet after it.
  mutating func settle(from: Double, to: Double, _ new: [(String, Double)], starts: [Double] = []) {
    var kept = new.indices.filter { new[$0].1 > cut }.map { (text: new[$0].0, from: starts.indices.contains($0) ? starts[$0] : new[$0].1, end: new[$0].1) }
    // Asked to finish early, Apple's settled text can lose words the live text had. The one with more words is kept.
    if let o = open, o.from < to {
      if wordCount(live) > wordCount(kept.map(\.text).joined()) { kept = [(live, max(o.from, cut), o.to)] }
      open = nil
    }
    before = ""
    words += (kept.isEmpty ? [] : [(" ", kept[0].from, kept[0].end)]) + kept
  }
  mutating func forget(before time: Double) {
    guard time > cut else { return }
    cut = time
    words.removeAll { $0.end <= cut }
    if let o = open, o.to <= cut { (open, before) = (nil, o.text) }
  }
}

/// Apple's on-device speech reader over one stream of sound. Words live in memory only, until `clear`.
final class Transcriber: @unchecked Sendable {
  let format: AVAudioFormat
  private let analyzer: SpeechAnalyzer
  private let feed: AsyncStream<AnalyzerInput>.Continuation
  private let lock = NSLock()
  private var heard = Heard(), fed = 0.0, settled = 0.0, lastResult = 0.0, broken = false

  /// English whose files are already on this Mac: Indian English first, as tried with the owner. Nothing here downloads.
  static func language() async -> Locale? {
    guard SpeechTranscriber.isAvailable else { return nil }
    let here = await SpeechTranscriber.installedLocales.map { $0.identifier(.bcp47) }
    let mine = "\(Locale.current.language.languageCode?.identifier ?? "")-\(Locale.current.region?.identifier ?? "")"
    let wanted = ["en-IN", mine, "en-US", "en-GB"].filter { $0.hasPrefix("en") }
    return (wanted.first(where: here.contains) ?? here.first { $0.hasPrefix("en") }).map(Locale.init(identifier:))
  }

  init?(_ language: Locale) async throws {
    let module = SpeechTranscriber(locale: language, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [.audioTimeRange])
    // macOS lends files that are already here only to an app that reserves them. `language` offers no others.
    _ = try? await AssetInventory.reserve(locale: language)
    guard await AssetInventory.status(forModules: [module]) == .installed,
      let f = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]), f.sampleRate == Double(Hearing.rate), f.channelCount == 1
    else { return nil }
    format = f
    analyzer = SpeechAnalyzer(modules: [module])
    let (sound, feed) = AsyncStream<AnalyzerInput>.makeStream()
    self.feed = feed
    let results = module.results
    Task { [weak self] in
      do {
        for try await r in results { self?.take(r) }
      } catch { self?.lock.withLock { self?.broken = true } }
    }
    try await analyzer.start(inputSequence: sound)
  }

  private func take(_ r: SpeechTranscriber.Result) {
    let from = r.range.start.seconds, to = r.range.end.seconds
    // Only settled text says when each word was.
    let words = r.text.runs.map { (String(r.text[$0.range].characters), $0.audioTimeRange?.end.seconds ?? to) }, starts = r.text.runs.map { $0.audioTimeRange?.start.seconds ?? from }
    lock.withLock {
      settled = max(settled, r.resultsFinalizationTime.seconds); lastResult = now()
      if r.isFinal { heard.settle(from: from, to: to, words, starts: starts) } else { heard.live(from: from, to: to, words.map(\.0).joined()) }
    }
  }
  func hear(_ b: AVAudioPCMBuffer) {
    lock.withLock { fed += Double(b.frameLength) / b.format.sampleRate }
    feed.yield(AnalyzerInput(buffer: b))
  }
  var failed: Bool { lock.withLock { broken } }
  var text: String { lock.withLock { heard.text } }
  func text(where spoken: (Double, Double) -> Bool) -> String { lock.withLock { heard.text(where: spoken) } }
  var began: Double? { lock.withLock { heard.began } }
  /// Forgets everything heard until now, also what is still on its way.
  func clear() { lock.withLock { heard.forget(before: fed) } }
  func forget(before time: Double) { lock.withLock { heard.forget(before: time) } }

  /// Settled up to the last sound (a word's tail may be cut a little short), or nothing new for half a second after
  /// asking. Apple never settles the quiet after it, so waiting for the newest sound could stall.
  static func settledEnough(settled: Double, lastSound: Double, still: Double) -> Bool { settled >= lastSound - 0.3 || still >= 0.5 }
  func settle(lastSound: Double, limit: Double = 3) async {
    let start = now()
    try? await analyzer.finalize(through: nil)
    let asked = now()
    while now() - start < limit {
      let (done, heardAt) = lock.withLock { (settled, lastResult) }
      if Self.settledEnough(settled: done, lastSound: lastSound, still: now() - max(asked, heardAt)) { break }
      try? await Task.sleep(for: .milliseconds(15))
    }
  }
  func end() async { feed.finish(); await analyzer.cancelAndFinishNow() }
}
