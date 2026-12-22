import AppKit
import Carbon.HIToolbox
import ServiceManagement
import WebKit

// L'app Mac de Clark, pour ce Mac seulement : une fenêtre sur l'interface déjà servie par le service
// launchd (localhost, port 4310 par défaut), le bonhomme dans la barre des menus, les notifications du Mac,
// et ⌃⌥C pour ouvrir Clark de partout. Un autre port (CLARK_WEB_PORT) se règle une fois :
//   defaults write local.clark.app port 4320

let clarkPort: Int = {
  let p = UserDefaults.standard.integer(forKey: "port")
  return (1024...65535).contains(p) ? p : 4310
}()
let clarkOrigin = "http://localhost:\(clarkPort)"
let clarkURL = URL(string: "\(clarkOrigin)/")!
let hotKeyLabel = "⌃⌥C"

/// Le bonhomme de Clark (la grille de la mascotte), en image « modèle » pour la barre des menus :
/// macOS la teinte seul en clair ou en sombre. Les yeux sont des trous.
func mascotTemplate(size: CGFloat = 18) -> NSImage {
  let grid = ["....XXXX....", "..XXXXXXXX..", ".XXXXXXXXXX.", "XXXXXXXXXXXX", "XX..XXXX..XX", "XX.XXXXX.XXX", "XXXXXXXXXXXX", "XXXXXXXXXXXX", ".XXXXXXXXXX.", "..XX....XX.."]
  let image = NSImage(size: NSSize(width: size, height: size), flipped: true) { rect in
    let cell = floor(rect.width / 12)
    let x0 = (rect.width - cell * 12) / 2
    let y0 = (rect.height - cell * 10) / 2
    NSColor.black.setFill()
    for (j, row) in grid.enumerated() {
      for (i, ch) in row.enumerated() where ch == "X" {
        NSRect(x: x0 + CGFloat(i) * cell, y: y0 + CGFloat(j) * cell, width: cell, height: cell).fill()
      }
    }
    return true
  }
  image.isTemplate = true
  return image
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate, NSMenuDelegate {
  var window: NSWindow!
  var webView: WKWebView!
  var statusItem: NSStatusItem!
  var statusLine = NSMenuItem(title: "Clark : …", action: nil, keyEquivalent: "")
  var loginItem = NSMenuItem(title: "Ouvrir à l'ouverture de session", action: #selector(toggleLogin), keyEquivalent: "")
  var notifyItem = NSMenuItem(title: "Autoriser les notifications…", action: #selector(openNotificationSettings), keyEquivalent: "")
  var hotKeyRef: EventHotKeyRef?
  var feed: Feed?
  var notifier: Notifier?
  var offline = false

  func applicationDidFinishLaunching(_ note: Notification) {
    buildMainMenu()
    buildWindow()
    buildStatusItem()
    registerHotKey()
    let notifier = Notifier(open: { [weak self] in self?.open(at: $0) }, isWatching: { [weak self] in NSApp.isActive && self?.window.isKeyWindow == true })
    self.notifier = notifier
    notifier.askPermission { [weak self] in self?.refreshNotifyItem() }
    feed = Feed(origin: clarkOrigin) { [weak self] in self?.show($0) }
    feed?.start()
    showWindow()
  }

  // Fermer la fenêtre garde Clark dans la barre des menus ; cliquer l'icône du Dock la rouvre.
  func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { false }
  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
    showWindow()
    return true
  }

  // MARK: Fenêtre

  func buildWindow() {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()
    // L'interface sait ainsi que les notifications sont montrées par l'app.
    config.applicationNameForUserAgent = "ClarkMac/1.1"
    webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = false
    webView.setValue(false, forKey: "drawsBackground")

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "Clark"
    window.minSize = NSSize(width: 420, height: 480)
    window.contentView = webView
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.center()
    window.setFrameAutosaveName("ClarkMain")
    webView.load(URLRequest(url: clarkURL))
  }

  @objc func showWindow() {
    if offline { webView.load(URLRequest(url: clarkURL)) }
    NSApp.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
  }

  @objc func toggleWindow() {
    if window.isKeyWindow && NSApp.isActive { window.orderOut(nil) } else { showWindow() }
  }

  @objc func reload() { webView.load(URLRequest(url: clarkURL)) }

  // Clark ne répond pas (service arrêté, Mac qui sort de veille) : une page simple, et on réessaie seul.
  func showOffline(_ reason: String) {
    offline = true
    let html = """
    <!doctype html><meta charset="utf-8"><style>
    body{margin:0;height:100vh;display:grid;place-items:center;background:#141412;color:#e8e6e1;font:15px/1.5 -apple-system,system-ui}
    main{max-width:420px;padding:24px}h1{font-size:17px;font-weight:500;margin:0 0 8px}p{margin:0 0 6px;color:#a8a59e}code{color:#e8e6e1}
    </style><main><h1>Clark ne répond pas</h1><p>Le service n'écoute pas sur <code>localhost:\(clarkPort)</code>.</p>
    <p>Je réessaie toutes les 5 secondes. Sinon : <code>launchctl kickstart -k gui/$(id -u)/local.clark</code></p>
    <p style="font-size:12px">\(reason)</p></main>
    """
    webView.loadHTMLString(html, baseURL: nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
      guard let self, self.offline else { return }
      self.webView.load(URLRequest(url: clarkURL))
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if webView.url?.host == "localhost" { offline = false }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    showOffline(error.localizedDescription)
  }

  // Les liens hors de Clark (GitHub, une PR…) s'ouvrent dans le navigateur, pas dans la fenêtre.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if let url = action.request.url, let scheme = url.scheme, ["http", "https", "mailto"].contains(scheme), url.host != "localhost", url.host != "127.0.0.1" {
      NSWorkspace.shared.open(url)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  // target="_blank" : même règle, dans le navigateur.
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = action.request.url { NSWorkspace.shared.open(url) }
    return nil
  }

  // Joindre un fichier depuis le champ de message.
  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.begin { completionHandler($0 == .OK ? panel.urls : nil) }
  }

  // Les confirmations du navigateur (repli quand la fenêtre de ui-sdk n'est pas chargée).
  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Annuler")
    completionHandler(alert.runModal() == .alertFirstButtonReturn)
  }

  func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let alert = NSAlert()
    alert.messageText = message
    alert.runModal()
    completionHandler()
  }

  // Le micro (dictée à Clark) : seulement pour l'interface de Clark sur ce Mac.
  func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    decisionHandler(origin.host == "localhost" && type == .microphone ? .grant : .deny)
  }

  // MARK: Barre des menus

  func buildStatusItem() {
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    statusItem.button?.image = mascotTemplate()
    statusItem.button?.imagePosition = .imageLeading
    statusItem.button?.toolTip = "Clark"
    let menu = NSMenu()
    menu.delegate = self
    statusLine.isEnabled = false
    menu.addItem(statusLine)
    menu.addItem(.separator())
    let open = NSMenuItem(title: "Ouvrir Clark  (\(hotKeyLabel))", action: #selector(showWindow), keyEquivalent: "")
    open.target = self
    menu.addItem(open)
    let waiting = NSMenuItem(title: "Ce qui t'attend", action: #selector(openInbox), keyEquivalent: "")
    waiting.target = self
    menu.addItem(waiting)
    menu.addItem(.separator())
    notifyItem.target = self
    notifyItem.isHidden = true
    menu.addItem(notifyItem)
    loginItem.target = self
    loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
    menu.addItem(loginItem)
    menu.addItem(.separator())
    let quit = NSMenuItem(title: "Quitter l'app (Clark continue de tourner)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    menu.addItem(quit)
    statusItem.menu = menu
  }

  @objc func openInbox() { open(at: "#a-traiter") }

  /// Ouvre Clark à cet endroit (« #a-traiter », « #conversation »…).
  func open(at hash: String) {
    showWindow()
    guard hash.range(of: "^#[a-z0-9/-]+$", options: .regularExpression) != nil else { return }
    webView.evaluateJavaScript("location.hash = '\(hash)'")
  }

  // Refusées dans macOS : le menu le dit, et mène au bon réglage.
  func menuWillOpen(_ menu: NSMenu) { refreshNotifyItem() }

  func refreshNotifyItem() { notifier?.isBlocked { [weak self] in self?.notifyItem.isHidden = !$0 } }

  @objc func openNotificationSettings() {
    NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=local.clark.app")!)
  }

  @objc func toggleLogin() {
    do {
      if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() } else { try SMAppService.mainApp.register() }
    } catch {
      let alert = NSAlert()
      alert.messageText = "Ouverture à la session impossible"
      alert.informativeText = error.localizedDescription
      alert.runModal()
    }
    loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
  }

  /// Ce que fait Clark, dès qu'il le dit : le nombre à côté du bonhomme = ce qui t'attend. nil : il ne répond pas.
  func show(_ update: Attention?) {
    var line = "Clark ne répond pas"
    var badge = ""
    if let update {
      let n = update.waiting
      line = n > 0 ? "\(n) chose\(n > 1 ? "s" : "") t'attend\(n > 1 ? "ent" : "")" : update.running > 0 ? "Clark travaille (\(update.running))" : "Clark est disponible"
      badge = n > 0 ? " \(n)" : ""
      notifier?.update(update.notices)
    }
    statusLine.title = line
    statusItem.button?.title = badge
    statusItem.button?.toolTip = line
  }

  // MARK: Raccourci global ⌃⌥C

  func registerHotKey() {
    var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, _, user in
      let me = Unmanaged<AppDelegate>.fromOpaque(user!).takeUnretainedValue()
      DispatchQueue.main.async { me.toggleWindow() }
      return noErr
    }, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), nil)
    let id = EventHotKeyID(signature: OSType(0x434C524B), id: 1) // « CLRK »
    RegisterEventHotKey(UInt32(kVK_ANSI_C), UInt32(controlKey | optionKey), id, GetApplicationEventTarget(), 0, &hotKeyRef)
  }

  // MARK: Menus de l'app (sans eux, ni copier-coller ni ⌘Q dans la fenêtre web)

  func buildMainMenu() {
    let main = NSMenu()
    let app = NSMenuItem()
    app.submenu = NSMenu()
    app.submenu?.addItem(withTitle: "Masquer Clark", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.submenu?.addItem(.separator())
    app.submenu?.addItem(withTitle: "Quitter Clark", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    main.addItem(app)

    let edit = NSMenuItem()
    edit.submenu = NSMenu(title: "Édition")
    edit.submenu?.addItem(withTitle: "Annuler", action: Selector(("undo:")), keyEquivalent: "z")
    edit.submenu?.addItem(withTitle: "Rétablir", action: Selector(("redo:")), keyEquivalent: "Z")
    edit.submenu?.addItem(.separator())
    edit.submenu?.addItem(withTitle: "Couper", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.submenu?.addItem(withTitle: "Copier", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.submenu?.addItem(withTitle: "Coller", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.submenu?.addItem(withTitle: "Tout sélectionner", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    main.addItem(edit)

    let view = NSMenuItem()
    view.submenu = NSMenu(title: "Présentation")
    let reloadItem = NSMenuItem(title: "Recharger", action: #selector(reload), keyEquivalent: "r")
    reloadItem.target = self
    view.submenu?.addItem(reloadItem)
    main.addItem(view)

    let win = NSMenuItem()
    win.submenu = NSMenu(title: "Fenêtre")
    win.submenu?.addItem(withTitle: "Réduire", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    win.submenu?.addItem(withTitle: "Fermer", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    main.addItem(win)
    NSApp.windowsMenu = win.submenu
    NSApp.mainMenu = main
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
