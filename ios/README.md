# Heart Sync on iPhone (Xcode)

A small native app that opens the phone page (`/phone?p=A` or `B`) in a web view.
The big screen stays a browser page (`/display`).

1. Get the code on your Mac: in Xcode, **Integrate → Clone…** (older Xcode: **Source Control → Clone…**),
   paste `https://github.com/lg689-hii/camhack`, pick this branch. Or `git clone` it in Terminal.
2. Open **`ios/HeartSync.xcodeproj`** (double-click it in Finder).
3. Click the blue **HeartSync** project icon → target **HeartSync** → **Signing & Capabilities** →
   **Team**: pick your Apple ID (Add an Account… if empty).
4. Check `serverURL` at the top of `HeartSync/HeartSyncApp.swift` matches your Cloudflare address.
5. Plug in the iPhone, choose it at the top of Xcode, press **▶ Run**.
   First time on the iPhone: **Settings → Privacy & Security → Developer Mode** on (it restarts), then
   **Settings → General → VPN & Device Management** → trust your developer certificate.

With a free Apple ID the app works for 7 days, then press Run again.
The simulator has no camera, so use a real phone.
