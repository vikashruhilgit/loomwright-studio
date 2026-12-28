// Studio's wallet helper: one call as a line of JSON on its input, one line of JSON as the answer, and it ends. It keeps
// nothing between calls, so there is nothing in it to lock. `electron/wallet/helper.ts` is the only caller and has the list.
//
// Studio keeps the input open until it has the answer. If Studio ends or takes the call back, the input closes and the
// helper ends too, with the question still on the screen or not.
import Foundation

struct Call: Decodable {
  let call: String
  let folder: String
  let items: [Item]?
  let secret: Data?
}
struct Answer: Encodable {
  var ok = true
  var why: String?
  var ready: Bool?
  var items: [String]?
  var secrets: [Data]?
}

func answer(_ line: Data) throws -> Answer {
  guard let call = try? JSONDecoder().decode(Call.self, from: line) else { throw Failure.badRequest }
  let store = try Store(call.folder)
  let items = call.items ?? []
  func one() throws -> Item {
    guard items.count == 1 else { throw Failure.badRequest }
    return items[0]
  }
  switch call.call {
  case "state":
    let refusal = Chip.ready()
    return Answer(why: refusal?.rawValue, ready: refusal == nil, items: try store.names())
  case "seal":
    guard let secret = call.secret else { throw Failure.badRequest }
    try store.seal(one(), secret)
  case "open": return Answer(secrets: try store.open(items))
  case "remove": try store.remove(one())
  case "wipe": try store.wipe()
  default: throw Failure.badRequest
  }
  return Answer()
}

var line = Data()
while line.last != 0x0A {
  let more = FileHandle.standardInput.availableData
  if more.isEmpty || line.count > Store.most * 2 { exit(1) }
  line.append(more)
}
Thread.detachNewThread {
  while !FileHandle.standardInput.availableData.isEmpty {}
  exit(1)
}
var said: Answer
do { said = try answer(line) } catch { said = Answer(ok: false, why: (error as? Failure ?? .failed).rawValue) }
FileHandle.standardOutput.write(try JSONEncoder().encode(said) + Data("\n".utf8))
exit(0)
