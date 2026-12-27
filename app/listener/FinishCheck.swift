// Does a sentence sound finished? This runs Smart Turn v3.2 (`smart-turn-v3.2.onnx`, BSD 2-Clause, licence beside it) on
// the last 8 seconds of sound, with Apple's own maths library and nothing else.
//
// Its layers are fixed (two convolutions, four transformer blocks, a pooled classifier), so they are written out here
// instead of adding a general model runtime of about 30 MB. The file's own numbers are read by name, and values are rounded
// between layers where the file says so: without that, 10 of 48 test clips were judged differently from the publisher's
// runtime. `tests/` compares the two.
import Accelerate
import CryptoKit
import Foundation

struct Matrix {
  let rows: Int, cols: Int
  var v: [Float]

  /// `self` × `b`, or × `b` with its rows as columns.
  func times(_ b: Matrix, turned: Bool = false) -> Matrix {
    let n = turned ? b.rows : b.cols
    var out = [Float](repeating: 0, count: rows * n)
    cblas_sgemm(CblasRowMajor, CblasNoTrans, turned ? CblasTrans : CblasNoTrans, Int32(rows), Int32(n), Int32(cols), 1, v, Int32(cols), b.v, Int32(b.cols), 0, &out, Int32(n))
    return Matrix(rows: rows, cols: n, v: out)
  }
  func plus(_ b: Matrix) -> Matrix { Matrix(rows: rows, cols: cols, v: vDSP.add(v, b.v)) }
  /// The same numbers added to every row.
  func plus(_ bias: [Float]) -> Matrix {
    var out = self
    for r in 0..<rows { for c in 0..<cols { out.v[r * cols + c] += bias[c] } }
    return out
  }
}

/// Rounds to one of 256 steps, as the file does between layers.
struct Rounder {
  let scale: Float, zero: Float
  func callAsFunction(_ x: Matrix) -> Matrix {
    Matrix(rows: x.rows, cols: x.cols, v: x.v.map { (min(255, max(0, ($0 / scale).rounded(.toNearestOrEven) + zero)) - zero) * scale })
  }
}

struct FinishCheck {
  static let sha256 = "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f"
  static let samples = 8 * 16_000
  private static let frames = 800, bands = 80, width = 384, heads = 6, blocks = 4

  private struct Block {
    let q: Matrix, k: Matrix, v: Matrix, out: Matrix, up: Matrix, down: Matrix
    let qBias: [Float], vBias: [Float], outBias: [Float], upBias: [Float], downBias: [Float]
    let norm1: ([Float], [Float]), norm2: ([Float], [Float])
  }
  private let conv1: Matrix, conv2: Matrix, conv1Bias: [Float], conv2Bias: [Float], places: Matrix
  private let layers: [Block], norm: ([Float], [Float])
  private let pool: Matrix, poolBias: [Float], score: Matrix, scoreBias: [Float]
  private let c0: Matrix, c0Bias: [Float], cNorm: ([Float], [Float]), c4: Matrix, c4Bias: [Float], c6: Matrix, c6Bias: [Float]
  private let round: [Rounder]
  private let window: [Float], cosines: Matrix, sines: Matrix, mel: Matrix

  /// Nil when the file is not exactly the pinned one.
  init?(file: URL) {
    guard let data = try? Data(contentsOf: file), SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == Self.sha256 else { return nil }
    let t = Tensors(data)
    // The publisher's export numbered the layers' weights in order: key, query, value, out, up, down.
    let names = [[25, 17, 32, 75, 79, 88], [100, 92, 107, 148, 152, 161], [173, 165, 180, 221, 225, 234], [246, 238, 253, 294, 298, 307]]
    layers = names.enumerated().map { i, n in
      let m = n.map { t.matrix("val_\($0)") }, at = "inner.encoder.layers.\(i)."
      func pair(_ s: String) -> ([Float], [Float]) { (t.plain(at + s + ".weight"), t.plain(at + s + ".bias")) }
      return Block(q: m[1], k: m[0], v: m[2], out: m[3], up: m[4], down: m[5], qBias: t.plain(at + "self_attn.q_proj.bias"), vBias: t.plain(at + "self_attn.v_proj.bias"),
                   outBias: t.plain(at + "self_attn.out_proj.bias"), upBias: t.plain(at + "fc1.bias"), downBias: t.plain(at + "fc2.bias"), norm1: pair("self_attn_layer_norm"), norm2: pair("final_layer_norm"))
    }
    (conv1, conv1Bias) = (t.matrix("inner.encoder.conv1.weight"), t.unpacked("inner.encoder.conv1.bias"))
    (conv2, conv2Bias) = (t.matrix("inner.encoder.conv2.weight"), t.unpacked("inner.encoder.conv2.bias"))
    places = Matrix(rows: 400, cols: Self.width, v: t.plain("inner.encoder.embed_positions.weight"))
    norm = (t.plain("inner.encoder.layer_norm.weight"), t.plain("inner.encoder.layer_norm.bias"))
    (pool, poolBias, score, scoreBias) = (t.matrix("val_311"), t.plain("inner.pool_attention.0.bias"), t.matrix("val_313"), t.plain("inner.pool_attention.2.bias"))
    (c0, c0Bias) = (t.matrix("inner.classifier.0.weight"), t.unpacked("inner.classifier.0.bias"))
    cNorm = (t.plain("inner.classifier.1.weight"), t.plain("inner.classifier.1.bias"))
    (c4, c4Bias) = (t.matrix("inner.classifier.4.weight"), t.unpacked("inner.classifier.4.bias"))
    (c6, c6Bias) = (t.matrix("inner.classifier.6.weight"), t.unpacked("inner.classifier.6.bias"))
    round = t.rounders
    guard round.count == 4 + 16 * Self.blocks + 10 else { return nil }
    window = (0..<400).map { Float(0.5 - 0.5 * cos(2 * Double.pi * Double($0) / 400)) }
    // Types are written out here and in `attend`: older compilers give up on these lines without them.
    var waves: [Double] = []
    for k in 0..<201 { for n in 0..<400 { waves.append(2 * Double.pi * Double((k * n) % 400) / 400) } }
    cosines = Matrix(rows: 201, cols: 400, v: waves.map { Float(cos($0)) })
    sines = Matrix(rows: 201, cols: 400, v: waves.map { Float(sin($0)) })
    mel = Self.melBands()
  }

  /// How finished it sounds, 0 to 1. `sound`: 16 kHz, one channel; only the last 8 seconds count.
  func ask(_ sound: [Float]) -> Float {
    var x = round[2](Self.gelu(round[1](Self.convolve(round[0](features(sound)), conv1, conv1Bias, step: 1))))
    x = Self.gelu(round[3](Self.convolve(x, conv2, conv2Bias, step: 2))).plus(places)
    for (i, b) in layers.enumerated() {
      let r = Array(round[(4 + 16 * i)..<(20 + 16 * i)])
      let a = r[0](Self.normal(x, b.norm1)), k = r[1](a.times(b.k)), q = r[2](a.times(b.q)).plus(b.qBias), v = r[4](r[3](a.times(b.v)).plus(b.vBias))
      x = x.plus(r[11](attend(q, k, v, r).times(b.out)).plus(b.outBias))
      let up = Self.gelu(r[13](r[12](Self.normal(x, b.norm2)).times(b.up)).plus(b.upBias))
      x = x.plus(r[15](r[14](up).times(b.down)).plus(b.downBias))
    }
    let r = Array(round.suffix(10))
    x = r[0](Self.normal(x, norm))
    var tanhs = r[1](x.times(pool)).plus(poolBias)
    tanhs.v = vForce.tanh(tanhs.v)
    let weights = Self.softmax(Matrix(rows: 1, cols: x.rows, v: r[3](r[2](tanhs).times(score)).plus(scoreBias).v))
    let one = r[6](Self.gelu(Self.normal(r[5](r[4](weights.times(x)).times(c0, turned: true).plus(c0Bias)), cNorm)))
    let two = r[8](Self.gelu(r[7](one.times(c4, turned: true).plus(c4Bias))))
    return 1 / (1 + exp(-r[9](two.times(c6, turned: true).plus(c6Bias)).v[0]))
  }

  private func attend(_ q: Matrix, _ k: Matrix, _ v: Matrix, _ r: [Rounder]) -> Matrix {
    let size = Self.width / Self.heads, scale = 1 / Float(size).squareRoot().squareRoot()
    let q = r[5](Matrix(rows: q.rows, cols: q.cols, v: vDSP.multiply(scale, q.v))), k = r[6](Matrix(rows: k.rows, cols: k.cols, v: vDSP.multiply(scale, k.v)))
    var out = q
    for h in 0..<Self.heads {
      func part(_ m: Matrix) -> Matrix {
        var v: [Float] = []
        for i in 0..<m.rows { let from: Int = i * m.cols + h * size; v += m.v[from..<(from + size)] }
        return Matrix(rows: m.rows, cols: size, v: v)
      }
      let heard = r[9](r[8](Self.softmax(r[7](part(q).times(part(k), turned: true)))).times(part(v)))
      for i in 0..<heard.rows {
        let to: Int = i * q.cols + h * size, from: Int = i * size
        out.v.replaceSubrange(to..<(to + size), with: heard.v[from..<(from + size)])
      }
    }
    return out
  }
  /// Three frames at a time over `x` (a row per frame), with an empty frame at each end.
  private static func convolve(_ x: Matrix, _ w: Matrix, _ bias: [Float], step: Int) -> Matrix {
    let rows = x.rows / step
    var seen = [Float](repeating: 0, count: rows * x.cols * 3)
    for r in 0..<rows { for k in 0..<3 {
      let from = r * step + k - 1
      if from >= 0, from < x.rows { for c in 0..<x.cols { seen[r * x.cols * 3 + c * 3 + k] = x.v[from * x.cols + c] } }
    } }
    return Matrix(rows: rows, cols: x.cols * 3, v: seen).times(w, turned: true).plus(bias)
  }
  private static func normal(_ x: Matrix, _ n: ([Float], [Float])) -> Matrix {
    var out = x
    for r in 0..<x.rows {
      let row = Array(x.v[(r * x.cols)..<((r + 1) * x.cols)]), mean = vDSP.mean(row)
      let scale = 1 / (vDSP.meanSquare(row) - mean * mean + 1e-5).squareRoot()
      for c in 0..<x.cols { out.v[r * x.cols + c] = (row[c] - mean) * scale * n.0[c] + n.1[c] }
    }
    return out
  }
  private static func gelu(_ x: Matrix) -> Matrix { Matrix(rows: x.rows, cols: x.cols, v: x.v.map { $0 * 0.5 * (1 + erff($0 / 1.4142135)) }) }
  private static func softmax(_ x: Matrix) -> Matrix {
    var out = x
    for r in 0..<x.rows {
      let row = Array(x.v[(r * x.cols)..<((r + 1) * x.cols)]), e = vForce.exp(vDSP.add(-vDSP.maximum(row), row))
      out.v.replaceSubrange((r * x.cols)..<((r + 1) * x.cols), with: vDSP.divide(e, vDSP.sum(e)))
    }
    return out
  }

  /// The sound as 800 frames of 80 loudness bands, as Whisper's feature extractor makes them. Short sound is padded in front.
  private func features(_ sound: [Float]) -> Matrix {
    let tail = sound.suffix(Self.samples)
    var x = [Float](repeating: 0, count: Self.samples - tail.count) + tail
    let mean = vDSP.mean(x)
    x = vDSP.multiply(1 / (vDSP.meanSquare(x) - mean * mean + 1e-7).squareRoot(), vDSP.add(-mean, x))
    let padded = x[1...200].reversed() + x + x[(x.count - 201)..<(x.count - 1)].reversed()
    var cut = [Float](); cut.reserveCapacity(Self.frames * 400)
    for f in 0..<Self.frames { cut += vDSP.multiply(padded[(f * 160)..<(f * 160 + 400)], window) }
    let frames = Matrix(rows: Self.frames, cols: 400, v: cut)
    let power = vDSP.add(vDSP.square(frames.times(cosines, turned: true).v), vDSP.square(frames.times(sines, turned: true).v))
    var m = Matrix(rows: Self.frames, cols: 201, v: power).times(mel, turned: true)
    m.v = vForce.log10(vDSP.threshold(m.v, to: 1e-10, with: .clampToThreshold))
    m.v = vDSP.threshold(m.v, to: vDSP.maximum(m.v) - 8, with: .clampToThreshold).map { ($0 + 4) / 4 }
    return m
  }
  /// 80 bands from 0 to 8000 Hz over 201 frequencies, on Slaney's scale.
  private static func melBands() -> Matrix {
    let step = 27 / log(6.4), top = 15 + log(8.0) * step
    let edges = (0..<82).map { i -> Double in let m = top * Double(i) / 81; return m >= 15 ? 1000 * exp((m - 15) / step) : m * 200 / 3 }
    return Matrix(rows: bands, cols: 201, v: (0..<bands).flatMap { b in (0..<201).map { k -> Float in
      let f = Double(k) * 40, up = (f - edges[b]) / (edges[b + 1] - edges[b]), down = (edges[b + 2] - f) / (edges[b + 2] - edges[b + 1])
      return Float(max(0, min(up, down)) * 2 / (edges[b + 2] - edges[b]))
    } })
  }
}

/// The numbers in the pinned file, by name. It reads only the few fields that file has; the checksum above means it never
/// sees another file.
private struct Tensors {
  private var found: [String: (dims: [Int], raw: Data)] = [:]
  /// In the order the file uses them.
  private(set) var rounders: [Rounder] = []

  init(_ file: Data) {
    guard let graph = Self.fields(file).first(where: { $0.0 == 7 })?.1 else { return }
    let parts = Self.fields(graph)
    for (field, tensor) in parts where field == 5 {
      var dims: [Int] = [], name = "", raw = Data()
      for (f, v) in Self.fields(tensor) {
        if f == 1 { var at = v.startIndex; while at < v.endIndex { dims.append(Self.number(v, &at)) } }
        if f == 8 { name = String(decoding: v, as: UTF8.self) }
        if f == 9 || f == 4 || f == 5 { raw = v }  // plain bytes, packed floats (the same bytes) or packed whole numbers
      }
      found[name] = (dims, raw)
    }
    for (field, node) in parts where field == 1 {
      let of = Self.fields(node), inputs = of.filter { $0.0 == 1 }.map { String(decoding: $0.1, as: UTF8.self) }
      guard of.contains(where: { $0.0 == 4 && $0.1 == Data("QuantizeLinear".utf8) }), let zero = found[inputs[2]]?.raw else { continue }
      var at = zero.startIndex
      rounders.append(Rounder(scale: plain(inputs[1])[0], zero: zero.isEmpty ? 0 : Float(Self.number(zero, &at))))
    }
  }
  private static func number(_ d: Data, _ at: inout Int) -> Int {
    var n = 0, shift = 0
    while true { let b = Int(d[at]); at += 1; n |= (b & 127) << shift; shift += 7; if b < 128 { return n } }
  }
  /// Each field's number and bytes; a plain number is left out.
  private static func fields(_ d: Data) -> [(Int, Data)] {
    var out: [(Int, Data)] = [], at = d.startIndex
    while at < d.endIndex {
      let key = number(d, &at)
      switch key & 7 {
      case 0: let from = at; _ = number(d, &at); out.append((key >> 3, d[from..<at]))
      case 2: let n = number(d, &at); out.append((key >> 3, d[at..<(at + n)])); at += n
      default: at += key & 7 == 5 ? 4 : 8
      }
    }
    return out
  }
  private func values<T>(_ name: String, _: T.Type) -> [T] {
    guard let raw = found[name]?.raw else { preconditionFailure("the pinned file has no \(name)") }
    return [T](unsafeUninitializedCapacity: raw.count / MemoryLayout<T>.size) { to, n in n = raw.copyBytes(to: to) / MemoryLayout<T>.size }
  }
  func plain(_ name: String) -> [Float] { values(name, Float.self) }
  /// Whole numbers and their scale, one for all or one for each row (or column, for the layers' weights).
  func unpacked(_ name: String) -> [Float] {
    let scale = plain(name + (name.hasSuffix(".bias") ? "_quantized_scale" : "_scale"))
    return values(name + "_quantized", Int32.self).enumerated().map { Float($1) * scale[scale.count == 1 ? 0 : $0] }
  }
  func matrix(_ name: String) -> Matrix {
    let dims = found[name + "_quantized"]!.dims, scale = plain(name + "_scale"), rows = dims[0], cols = dims.dropFirst().reduce(1, *), byRow = !name.hasPrefix("val_")
    return Matrix(rows: rows, cols: cols, v: values(name + "_quantized", Int8.self).enumerated().map { Float($1) * scale[scale.count == 1 ? 0 : byRow ? $0 / cols : $0 % cols] })
  }
}
