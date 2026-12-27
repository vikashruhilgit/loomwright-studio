import AVFoundation

/// The ways to open the sound, best first. The next one is tried only when the one before fails.
enum Setup: CaseIterable {
  case echoMatched  // echo removal, both sides in the format it chose
  case echoMono     // echo removal, both sides in one channel
  case plain        // no echo removal
}
struct SetupFailure: Error {}

/// Tries each setup in order and stops at the first that works. `open` closes what it opened when it fails.
func firstWorking<T>(open: (Setup) async throws -> T) async -> T? {
  for s in Setup.allCases { if let it = try? await open(s) { return it } }
  return nil
}
/// Apple's sound code can fail with an error or raise an exception, which Swift can't catch. Both become a failure.
func step(_ body: () throws -> Void) throws {
  var failed = false
  if catchReason({ do { try body() } catch { failed = true } }) != nil || failed { throw SetupFailure() }
}

/// The ONE place that opens the microphone. Only `main.swift` makes one, only for a talk the owner started.
/// Echo removal takes what the Mac plays out of what the microphone hears, whoever plays it. Wright's voice has an engine of its
/// own beside it: played through the one with echo removal, macOS treats it as the far end of a phone call and changes how it
/// sounds. Both follow the Mac's sound output.
final class Microphone: @unchecked Sendable {
  private let engine = AVAudioEngine(), voice: AVAudioSourceNode, lock = NSLock()
  /// Plays the voice. Without echo removal it is the same engine.
  private var speaker: AVAudioEngine
  private(set) var setup = Setup.plain, restarts = 0
  private var sink: AVAudioSinkNode?, watches: [NSObjectProtocol] = [], tapped = false, open = false, real = false
  private let lost: () -> Void

  private init(_ mouth: Mouth, lost: @escaping () -> Void) { voice = mouth.source(); speaker = engine; self.lost = lost }

  static func open(_ listener: Listener, _ mouth: Mouth, lost: @escaping () -> Void) async -> Microphone? {
    await firstWorking { setup in
      let m = Microphone(mouth, lost: lost)
      do { try m.start(setup, listener); try await m.soundArrives() } catch {
        m.close()
        try? await Task.sleep(for: .milliseconds(250))
        throw error
      }
      return m
    }
  }

  private func start(_ setup: Setup, _ listener: Listener) throws {
    let input = engine.inputNode
    self.setup = setup
    if setup != .plain {
      speaker = AVAudioEngine()
      try step {
        try input.setVoiceProcessingEnabled(true)
        input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
      }
    }
    let f = input.outputFormat(forBus: 0)
    guard f.sampleRate > 0, f.channelCount > 0, let mono = AVAudioFormat(standardFormatWithSampleRate: f.sampleRate, channels: 1) else { throw SetupFailure() }
    try step {
      speaker.attach(voice)
      speaker.connect(voice, to: speaker.mainMixerNode, format: Mouth.format)
      // With echo removal on, the microphone's and the speaker's formats must be the same, or it fails with -10875.
      if setup == .echoMatched { engine.connect(engine.mainMixerNode, to: engine.outputNode, format: f) }
      if setup == .echoMono { engine.connect(engine.mainMixerNode, to: engine.outputNode, format: mono) }
    }
    try step {
      if setup == .echoMono {
        let k = AVAudioSinkNode { [weak self] _, n, list in
          let b = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: list))[0]
          if let p = b.mData { self?.got(p.assumingMemoryBound(to: Float.self), Int(n), max(1, Int(b.mNumberChannels)), mono, listener) }
          return noErr
        }
        sink = k
        engine.attach(k)
        engine.connect(input, to: k, format: mono)
      } else {
        // Echo removal gives several channels; the first is the cleaned one.
        input.installTap(onBus: 0, bufferSize: 1024, format: f) { [weak self] b, _ in
          if let p = b.floatChannelData { self?.got(p[0], Int(b.frameLength), b.stride, mono, listener) }
        }
        tapped = true
      }
    }
    try startAll()
    open = true
    // macOS stops an engine when a device or format changes; it can usually start again as it is.
    watches = engines.map { e in
      NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: e, queue: .main) { [weak self] _ in self?.changed() }
    }
  }
  private var engines: [AVAudioEngine] { speaker === engine ? [engine] : [engine, speaker] }
  /// Echo removal first, so it is there when the voice begins.
  private func startAll() throws {
    try step { for e in self.engines { e.prepare(); try e.start() } }
  }
  /// Both start again when one stopped, so both are on the output the Mac uses now.
  private func changed() {
    guard open, engines.contains(where: { !$0.isRunning }) else { return }
    restarts += 1
    do { try step { self.engines.forEach { $0.stop() } }; try startAll() } catch { lost() }
  }
  private func got(_ data: UnsafePointer<Float>, _ n: Int, _ stride: Int, _ mono: AVAudioFormat, _ listener: Listener) {
    guard n > 0, let m = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: AVAudioFrameCount(n)), let d = m.floatChannelData?[0] else { return }
    m.frameLength = AVAudioFrameCount(n)
    var any = false
    for i in 0..<n { d[i] = data[i * stride]; if d[i] != 0 { any = true } }
    if any { lock.withLock { real = true } }
    listener.hear(m)
  }
  /// Started is not enough: real sound must arrive. Exact zeros mean a dead input.
  private func soundArrives() async throws {
    let end = now() + 2.5
    while now() < end {
      if lock.withLock({ real }) { return }
      try? await Task.sleep(for: .milliseconds(20))
    }
    throw SetupFailure()
  }
  private func close() {
    open = false
    watches.forEach(NotificationCenter.default.removeObserver)
    _ = catchReason {
      if self.tapped { self.engine.inputNode.removeTap(onBus: 0) }
      self.engines.forEach { $0.stop() }
    }
  }
}
