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
/// Echo removal takes the Mac's own sounds out of what the microphone hears. The player is silent for now; the setup
/// is kept as it was tried with the owner, where Wright's voice plays through it.
final class Microphone: @unchecked Sendable {
  private let engine = AVAudioEngine(), player = AVAudioPlayerNode(), lock = NSLock()
  private var sink: AVAudioSinkNode?, watch: NSObjectProtocol?, tapped = false, open = false, real = false
  private let lost: () -> Void

  private init(lost: @escaping () -> Void) { self.lost = lost }

  static func open(_ listener: Listener, lost: @escaping () -> Void) async -> Microphone? {
    await firstWorking { setup in
      let m = Microphone(lost: lost)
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
    if setup != .plain {
      try step {
        try input.setVoiceProcessingEnabled(true)
        input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
      }
    }
    let f = input.outputFormat(forBus: 0)
    guard f.sampleRate > 0, f.channelCount > 0, let mono = AVAudioFormat(standardFormatWithSampleRate: f.sampleRate, channels: 1) else { throw SetupFailure() }
    try step {
      engine.attach(player)
      engine.connect(player, to: engine.mainMixerNode, format: AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1))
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
    try step { engine.prepare(); try engine.start(); player.play() }
    open = true
    // macOS stops the engine when a device or format changes; it can usually start again as it is.
    watch = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
      guard let self, self.open, !self.engine.isRunning else { return }
      do { try step { try self.engine.start(); self.player.play() } } catch { self.lost() }
    }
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
    if let watch { NotificationCenter.default.removeObserver(watch) }
    _ = catchReason {
      if self.tapped { self.engine.inputNode.removeTap(onBus: 0) }
      self.engine.stop()
    }
  }
}
