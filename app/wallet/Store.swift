// The locked files: one for each item, in one folder. Apple's CryptoKit does the encryption (HPKE with P-256, HKDF-SHA256
// and AES-256-GCM); nothing here is a cipher of Studio's own.
//
// - Every item has its own key, so removing the file removes the key too. Writing an item again makes a new one.
// - Locking needs only the key's public half, so it asks nobody. Opening needs the finger.
// - The item's name and site are locked in with it: a file under another name, or asked for with another site, doesn't open.
// - The file doesn't show the site, the username or how long the secret is, only its size in steps of 1 KiB.
import CryptoKit
import Foundation

enum Failure: String, Error {
  case badRequest = "bad_request", missing, refused, failed
  case unavailable, cancelled, notRecognised = "not_recognised", lockedOut = "locked_out"
}

struct Item: Decodable {
  let item: String
  let site: String?

  /// Names go into file names and sites into the question the owner reads, so both are held to plain characters.
  func check() throws {
    guard item.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,63}/) != nil else { throw Failure.badRequest }
    if let site { guard site.utf8.count <= 260, site.wholeMatch(of: /https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?/) != nil else { throw Failure.badRequest } }
  }
  var bound: Data { Data("\(item)\n\(site ?? "")".utf8) }
}

private struct Sealed: Codable {
  var version = 1
  let key, start, box: Data
}

struct Store {
  static let most = 4 << 20
  private static let suite = HPKE.Ciphersuite.P256_SHA256_AES_GCM_256
  private static let purpose = Data("loomwright-studio wallet 1".utf8)
  private static let step = 1024
  private static let ending = ".locked"
  let folder: String

  init(_ folder: String) throws {
    guard folder.hasPrefix("/") else { throw Failure.badRequest }
    self.folder = folder
    var found = stat()
    if lstat(folder, &found) != 0 { guard errno == ENOENT else { throw Failure.failed } }
    else { guard found.st_mode & S_IFMT == S_IFDIR, found.st_uid == getuid() else { throw Failure.failed } }
  }

  private func path(_ item: Item) -> String { "\(folder)/\(item.item)\(Store.ending)" }
  /// The new file while it is written. One name for each item, so one that was cut off is found again.
  private func part(_ path: String) -> String { "\(path).new" }

  /// The folder is the owner's alone. `init` has refused a link in its place already.
  private func prepare() throws {
    if mkdir(folder, 0o700) != 0 && errno != EEXIST { throw Failure.failed }
    let fd = Darwin.open(folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
    guard fd >= 0 else { throw Failure.failed }
    defer { close(fd) }
    guard fchmod(fd, 0o700) == 0 else { throw Failure.failed }
  }

  /// What is in the folder; nothing when there is no folder yet. One that can't be read is an error, not an empty wallet.
  private func files() throws -> [String] {
    do { return try FileManager.default.contentsOfDirectory(atPath: folder) } catch CocoaError.fileReadNoSuchFile { return [] } catch { throw Failure.failed }
  }
  func names() throws -> [String] {
    try files().filter { $0.hasSuffix(Store.ending) }.map { String($0.dropLast(Store.ending.count)) }.filter { (try? Item(item: $0, site: nil).check()) != nil }.sorted()
  }

  func seal(_ item: Item, _ secret: Data) throws {
    try item.check()
    guard secret.count <= Store.most else { throw Failure.badRequest }
    var padded = withUnsafeBytes(of: UInt32(secret.count).bigEndian) { Data($0) } + secret
    padded.append(Data(count: (Store.step - padded.count % Store.step) % Store.step))
    guard let key = try? Chip.newKey() else { throw Failure.unavailable }
    var sender = try HPKE.Sender(recipientKey: key.publicKey, ciphersuite: Store.suite, info: Store.purpose)
    let box = try sender.seal(padded, authenticating: item.bound)
    try prepare()
    let encoder = JSONEncoder()
    // Otherwise each `/` takes two characters. How many there are is chance, and the size would tell more than its step.
    encoder.outputFormatting = .withoutEscapingSlashes
    try write(encoder.encode(Sealed(key: key.dataRepresentation, start: sender.encapsulatedKey, box: box)), to: path(item))
  }

  /// All of them with one question, or none. What can be seen to be wrong without the key is refused before asking.
  func open(_ items: [Item]) throws -> [Data] {
    for item in items { try item.check() }
    let sites = items.compactMap(\.site)
    guard !items.isEmpty, items.count <= 8, sites.count <= 1 else { throw Failure.badRequest }
    let files = try items.map { try read(path($0)) }
    let answer = try Chip.ask(Store.question(site: sites.first, more: items.count > sites.count))
    return try zip(items, files).map { item, file in
      do {
        var recipient = try HPKE.Recipient(privateKey: Chip.key(file.key, answer), ciphersuite: Store.suite, info: Store.purpose, encapsulatedKey: file.start)
        let padded = try recipient.open(file.box, authenticating: item.bound)
        let size = padded.prefix(4).reduce(0) { $0 << 8 | Int($1) }
        guard padded.count >= 4, size <= padded.count - 4 else { throw Failure.refused }
        return Data(padded.dropFirst(4).prefix(size))
      } catch {
        #if NO_QUESTION
        FileHandle.standardError.write(Data("\(error)\n".utf8))
        #endif
        throw Failure.refused
      }
    }
  }

  /// What the owner reads. macOS puts "Loomwright Studio is trying to" before it. The site is the one locked in with the
  /// login, so the question can't name one site and open another's.
  static func question(site: String?, more: Bool) -> String {
    let saved = "unlock your saved sign-ins"
    guard let site else { return saved }
    let name = site.dropFirst("https://".count)
    return more ? "sign in to \(name) and \(saved)" : "sign in to \(name)"
  }

  func remove(_ item: Item) throws {
    try item.check()
    try delete([path(item), part(path(item))])
  }

  /// Every item, and anything half-written. Needs no finger.
  func wipe() throws { try delete(files().filter { $0.contains(Store.ending) }.map { "\(folder)/\($0)" }) }

  /// All that can go, goes; then it says whether one stayed.
  private func delete(_ paths: [String]) throws {
    let stayed = paths.filter { unlink($0) != 0 && errno != ENOENT }
    if !stayed.isEmpty { throw Failure.failed }
  }

  private func read(_ path: String) throws -> Sealed {
    let fd = Darwin.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    guard fd >= 0 else { throw errno == ENOENT ? Failure.missing : errno == ELOOP ? Failure.refused : Failure.failed }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    guard let data = try? file.read(upToCount: Store.most * 2), let sealed = try? JSONDecoder().decode(Sealed.self, from: data), sealed.version == 1, !sealed.key.isEmpty, sealed.start.count == 65, sealed.box.count > 16 else { throw Failure.refused }
    return sealed
  }

  /// Whole or not at all: a new file beside the old one, on disk before it takes its place.
  private func write(_ data: Data, to path: String) throws {
    let part = part(path)
    unlink(part)
    let fd = Darwin.open(part, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    guard fd >= 0 else { throw Failure.failed }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    do {
      try file.write(contentsOf: data)
      guard fcntl(fd, F_FULLFSYNC) == 0 || fsync(fd) == 0, rename(part, path) == 0 else { throw Failure.failed }
    } catch {
      unlink(part)
      throw Failure.failed
    }
  }
}
