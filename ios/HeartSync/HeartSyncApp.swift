// Heart Sync iPhone app: a thin native shell around the phone web page.
// Everything you see (title page, scanner, pulse screen) comes from the
// server, so pushing to main updates the app: just close and reopen it.
// Rebuild in Xcode only when this file or the icon changes. See ios/README.md.

import SwiftUI
import WebKit

// Where the server lives. Change this if your Cloudflare address is different.
let serverURL = "https://camhack.lg689.workers.dev"

// the app's dark green, shown while the page loads
let night = UIColor(red: 0x1f / 255, green: 0x30 / 255, blue: 0x29 / 255, alpha: 1)

@main
struct HeartSyncApp: App {
    var body: some Scene {
        WindowGroup { ContentView() }
    }
}

// follows the page's theme colour, so the status bar text stays readable
final class Chrome: ObservableObject {
    @Published var dark = true
}

struct ContentView: View {
    @StateObject private var chrome = Chrome()

    var body: some View {
        PhoneWebView(url: URL(string: "\(serverURL)/phone")!, chrome: chrome)
            .ignoresSafeArea()                      // the page handles the notch and home bar itself
            .background(Color(uiColor: night))
            .preferredColorScheme(chrome.dark ? .dark : .light)
            .onAppear { UIApplication.shared.isIdleTimerDisabled = true }   // keep the screen on
    }
}

struct PhoneWebView: UIViewRepresentable {
    let url: URL
    let chrome: Chrome

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true                 // camera preview inside the page, not full screen
        config.mediaTypesRequiringUserActionForPlayback = []

        let web = WKWebView(frame: .zero, configuration: config)
        web.uiDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = night
        web.scrollView.backgroundColor = night
        web.underPageBackgroundColor = night
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never  // let the page's safe-area padding do the work
        web.allowsBackForwardNavigationGestures = true          // swipe back from the pulse screen to the title page

        // status bar: light text on dark pages, dark text on light ones
        context.coordinator.themeWatch = web.observe(\.themeColor, options: [.initial, .new]) { web, _ in
            guard let colour = web.themeColor else { return }
            var brightness: CGFloat = 0
            _ = colour.getHue(nil, saturation: nil, brightness: &brightness, alpha: nil)
            DispatchQueue.main.async { chrome.dark = brightness < 0.5 }
        }

        // always load the newest version from the server (keeps saved settings, drops cached files)
        let cached: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache]
        WKWebsiteDataStore.default().removeData(ofTypes: cached, modifiedSince: .distantPast) {
            web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
        }
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKUIDelegate {
        var themeWatch: NSKeyValueObservation?

        // Let the page use the camera without asking a second time
        // (iOS already asked once, using the Camera Usage Description).
        func webView(_ webView: WKWebView,
                     requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo,
                     type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(.grant)
        }
    }
}
