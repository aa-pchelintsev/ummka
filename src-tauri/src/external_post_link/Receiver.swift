import AppKit

final class Receipt: NSObject, NSApplicationDelegate {
    func application(_ application: NSApplication, open urls: [URL]) {
        let path = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("receipt")
        do {
            try urls.map(\.absoluteString).joined(separator: "\n").write(to: path, atomically: true, encoding: .utf8)
        } catch { exit(1) }
        application.terminate(nil)
    }
}
let app = NSApplication.shared
let delegate = Receipt()
app.delegate = delegate
DispatchQueue.main.asyncAfter(deadline: .now()+10) { exit(2) }
app.run()
