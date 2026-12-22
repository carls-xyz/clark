// swift-tools-version:5.9
// L'app Mac de Clark : une fenêtre sur l'interface qui tourne déjà sur ce Mac (localhost, port 4310 par défaut),
// avec le bonhomme dans la barre des menus, les notifications du Mac et un raccourci global. Rien n'est dupliqué : Clark reste le
// service launchd ; l'app n'est qu'un client. Construite et signée pour ce Mac par mac/build.sh.
import PackageDescription

let package = Package(
  name: "Clark",
  platforms: [.macOS(.v14)],
  targets: [.executableTarget(name: "Clark", path: "Sources/Clark")]
)
