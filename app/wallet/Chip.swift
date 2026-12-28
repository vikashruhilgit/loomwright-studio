// The key in this Mac's Secure Enclave. It never leaves the chip, and the chip uses it only after a finger that was
// enrolled when the key was made: no Mac password instead, and enrolling another finger makes the key useless.
//
// The tests build the helper with `tests/StandIn.swift` in this file's place, so the shipped one has no way round the chip.
import CryptoKit
import Foundation
import LocalAuthentication

enum Chip {
  typealias Key = SecureEnclave.P256.KeyAgreement.PrivateKey

  private static func rule() throws -> SecAccessControl {
    guard let rule = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], nil) else { throw Failure.failed }
    return rule
  }

  /// Whether a finger can open anything on this Mac right now. Asks nobody.
  static func ready() -> Failure? {
    var error: NSError?
    guard SecureEnclave.isAvailable else { return .unavailable }
    return LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) ? nil : Failure(error, else: .unavailable)
  }

  static func newKey() throws -> Key { try Key(accessControl: rule()) }

  /// Asks for the finger once. The answer opens the keys of this one call and is then dropped.
  static func ask(_ reason: String) throws -> LAContext {
    let context = LAContext()
    #if NO_QUESTION
    // Tests only: straight to the chip without a finger, which has to refuse.
    context.interactionNotAllowed = true
    FileHandle.standardError.write(Data("rule: \(try rule())\n".utf8))
    #else
    context.localizedFallbackTitle = ""
    let answered = DispatchSemaphore(value: 0)
    var refusal: Failure?
    context.evaluateAccessControl(try rule(), operation: .useKeyKeyExchange, localizedReason: reason) { yes, error in
      refusal = yes ? nil : Failure(error, else: .failed)
      answered.signal()
    }
    answered.wait()
    if let refusal { throw refusal }
    #endif
    return context
  }

  static func key(_ data: Data, _ context: LAContext) throws -> Key { try Key(dataRepresentation: data, authenticationContext: context) }
}

extension Failure {
  init(_ error: Error?, else other: Failure) {
    switch (error as? LAError)?.code {
    case .userCancel, .systemCancel, .appCancel, .userFallback: self = .cancelled
    case .authenticationFailed: self = .notRecognised
    case .biometryLockout: self = .lockedOut
    case .biometryNotAvailable, .biometryNotEnrolled, .biometryNotPaired, .biometryDisconnected, .passcodeNotSet: self = .unavailable
    default: self = other
    }
  }
}
