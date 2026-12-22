import Foundation

/// Une notification choisie par Clark (réglages et heures calmes déjà appliqués). `card` : une demande qui
/// attend ta réponse, retirée du centre de notifications dès qu'elle est tranchée, ici ou ailleurs.
struct Notice: Decodable {
  let id: String
  let title: String
  let body: String
  let hash: String
  let card: Bool
}

/// Ce qui t'attend, en bref (src/gateway/attention.ts).
struct Attention: Decodable {
  let waiting: Int
  let running: Int
  let notices: [Notice]
}

/// Le fil de Clark pour l'app : une connexion gardée ouverte, sur laquelle il n'envoie que ce qui change.
/// Rien à relire à intervalle fixe ; coupée (Clark redémarre), elle est rouverte toutes les 5 s.
final class Feed: NSObject, URLSessionDataDelegate {
  private let request: URLRequest
  private let onUpdate: (Attention?) -> Void
  private var buffer = Data()
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    // Clark envoie un signe de vie toutes les 25 s : un silence plus long, c'est une connexion morte.
    config.timeoutIntervalForRequest = 60
    return URLSession(configuration: config, delegate: self, delegateQueue: .main)
  }()

  init(origin: String, onUpdate: @escaping (Attention?) -> Void) {
    var request = URLRequest(url: URL(string: "\(origin)/api/events?veille=mac")!)
    request.setValue(origin, forHTTPHeaderField: "Origin")
    self.request = request
    self.onUpdate = onUpdate
  }

  func start() {
    buffer.removeAll()
    session.dataTask(with: request).resume()
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    completionHandler((response as? HTTPURLResponse)?.statusCode == 200 ? .allow : .cancel)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    buffer.append(data)
    let end = Data("\n\n".utf8)
    while let range = buffer.range(of: end) {
      let block = String(decoding: buffer[buffer.startIndex..<range.lowerBound], as: UTF8.self)
      buffer.removeSubrange(buffer.startIndex..<range.upperBound)
      guard let line = block.split(separator: "\n").first(where: { $0.hasPrefix("data: ") }) else { continue }
      if let update = try? JSONDecoder().decode(Attention.self, from: Data(line.dropFirst(6).utf8)) { onUpdate(update) }
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    onUpdate(nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in self?.start() }
  }
}
