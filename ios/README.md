# Heart Sync on iPhone (Xcode)

`HeartSyncApp.swift` is a small native app that opens the phone page (`/phone?p=A` or `B`) in a web view.
The big screen stays a browser page (`/display`).

1. Xcode → **File → New → Project… → iOS → App**. Product Name `HeartSync`, Interface **SwiftUI**, Language **Swift**.
2. Delete the generated `ContentView.swift`. Replace everything in `HeartSyncApp.swift` with this folder's `HeartSyncApp.swift`.
3. Check `serverURL` at the top of the file matches your Cloudflare address.
4. Click the project (blue icon) → target **HeartSync** → **Info** tab → hover a row → **+** → add
   **Privacy - Camera Usage Description** = `Reads your pulse from your fingertip.`
5. **Signing & Capabilities** tab → **Team**: pick your Apple ID (Add Account… if empty). If the bundle id is taken, change it.
6. Plug in the iPhone, choose it at the top of Xcode, press **▶ Run**.
   First time: on the iPhone, **Settings → Privacy & Security → Developer Mode** on (restarts), and
   **Settings → General → VPN & Device Management** → trust your developer certificate.

With a free Apple ID the app works for 7 days, then press Run again.
The simulator has no camera, so use a real phone.
