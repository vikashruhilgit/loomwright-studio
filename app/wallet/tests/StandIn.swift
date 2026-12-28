// Stands in for `Chip.swift` in the tests: a key in the file instead of in the chip, and an answer from the environment
// instead of a finger. It is never in the app; `check-package.mjs` lists every program that may be.
import CryptoKit
import Foundation

enum Chip {
  typealias Key = P256.KeyAgreement.PrivateKey
  private static var answer: String { ProcessInfo.processInfo.environment["STAND_IN_ANSWER"] ?? "yes" }

  static func ready() -> Failure? { answer == "unavailable" ? .unavailable : nil }
  static func newKey() throws -> Key { Key() }
  static func ask(_ reason: String) throws -> Bool {
    FileHandle.standardError.write(Data("asked: \(reason)\n".utf8))
    if answer == "wait" { while true { sleep(1) } }
    if let refusal = Failure(rawValue: answer) { throw refusal }
    return true
  }
  static func key(_ data: Data, _: Bool) throws -> Key { try Key(rawRepresentation: data) }
}
extension P256.KeyAgreement.PrivateKey {
  var dataRepresentation: Data { rawRepresentation }
}
