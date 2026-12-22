import AppKit
import UserNotifications

/// Les notifications du Mac. Clark décide lesquelles partent (Réglages › Notifications) ; ici, on montre
/// celles qui viennent d'arriver, une seule fois, et on retire celles auxquelles tu as déjà répondu.
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
  private let center = UNUserNotificationCenter.current()
  private let open: (String) -> Void
  private let isWatching: () -> Bool
  /// Déjà là ou déjà montrées. nil avant le premier relevé : à l'ouverture de l'app, rien n'est nouveau.
  private var seen: Set<String>?
  private var shownCards: Set<String> = []

  /// `open` : ouvrir Clark à cet endroit. `isWatching` : la fenêtre de Clark est sous tes yeux.
  init(open: @escaping (String) -> Void, isWatching: @escaping () -> Bool) {
    self.open = open
    self.isWatching = isWatching
    super.init()
    center.delegate = self
  }

  func askPermission(_ done: @escaping () -> Void) {
    center.requestAuthorization(options: [.alert, .sound]) { _, _ in DispatchQueue.main.async(execute: done) }
  }

  func isBlocked(_ answer: @escaping (Bool) -> Void) {
    center.getNotificationSettings { settings in
      DispatchQueue.main.async { answer(settings.authorizationStatus == .denied) }
    }
  }

  func update(_ notices: [Notice]) {
    let ids = Set(notices.map(\.id))
    let answered = shownCards.subtracting(ids)
    if !answered.isEmpty {
      center.removeDeliveredNotifications(withIdentifiers: Array(answered))
      shownCards.subtract(answered)
    }
    guard let before = seen else {
      seen = ids
      return
    }
    seen = before.union(ids)
    let fresh = notices.filter { !before.contains($0.id) }
    if fresh.isEmpty || isWatching() { return }
    // Plusieurs d'un coup (fin des heures calmes, Clark qui revient) : une seule notification.
    if fresh.count > 3 {
      let titles = fresh.prefix(3).map(\.title).joined(separator: ", ")
      show(Notice(id: "groupe", title: "\(fresh.count) nouvelles de Clark", body: "\(titles)…", hash: "#a-traiter", card: false), sound: fresh.contains(where: \.card))
    } else {
      for notice in fresh {
        show(notice, sound: notice.card)
        if notice.card { shownCards.insert(notice.id) }
      }
    }
  }

  private func show(_ notice: Notice, sound: Bool) {
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    content.threadIdentifier = "clark"
    content.userInfo = ["hash": notice.hash]
    // Un son seulement quand Clark t'attend.
    if sound { content.sound = .default }
    center.add(UNNotificationRequest(identifier: notice.id, content: content, trigger: nil))
  }

  // L'app peut être devant sans que sa fenêtre soit ouverte : la notification se montre quand même.
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .list, .sound])
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    let hash = response.notification.request.content.userInfo["hash"] as? String ?? "#a-traiter"
    DispatchQueue.main.async { self.open(hash) }
    done()
  }
}
