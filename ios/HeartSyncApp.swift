// Heart Sync iPhone app: a thin native wrapper around the phone web page.
// Paste this whole file into the Xcode project (replacing the generated
// <Name>App.swift and ContentView.swift). See ios/README.md.

import SwiftUI
import WebKit

// Where the server lives. Change this if your Cloudflare address is different.
let serverURL = "https://camhack.lg689.workers.dev"

@main
struct HeartSyncApp: App {
    var body: some Scene {
        WindowGroup { ContentView() }
    }
}

struct ContentView: View {
    @State private var player: String? = nil

    var body: some View {
        if let p = player {
            ZStack(alignment: .topLeading) {
                PhoneWebView(url: URL(string: "\(serverURL)/phone?p=\(p)")!)
                    .ignoresSafeArea(edges: .bottom)
                Button("‹ Back") { player = nil }
                    .padding(8)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(.leading, 12)
            }
            .onAppear { UIApplication.shared.isIdleTimerDisabled = true }   // keep screen on
            .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
        } else {
            VStack(spacing: 24) {
                Text("❤️ Heart Sync").font(.largeTitle).bold()
                Text("Which heart are you?").foregroundStyle(.secondary)
                HStack(spacing: 20) {
                    ForEach(["A", "B"], id: \.self) { p in
                        Button { player = p } label: {
                            Text(p).font(.system(size: 48, weight: .bold))
                                .frame(width: 120, height: 120)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(p == "A" ? .red : .pink)
                    }
                }
            }
        }
    }
}

struct PhoneWebView: UIViewRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true                 // camera preview inside the page, not full screen
        config.mediaTypesRequiringUserActionForPlayback = []
        let web = WKWebView(frame: .zero, configuration: config)
        web.uiDelegate = context.coordinator
        web.scrollView.bounces = false
        web.load(URLRequest(url: url))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKUIDelegate {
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
