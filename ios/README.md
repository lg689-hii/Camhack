# Heart Sync on iPhone (Xcode)

A native shell that opens the phone page (`/phone`) full-screen, with native sensor support:

- **Native pulse camera:** the rear camera at **60 fps** with the torch on. Once the finger has been on for 1 s, it **locks exposure, ISO, white balance and focus** (and dims slightly first if red is clipping), and unlocks when the finger comes off. Stabilisation, HDR and low-light boost are off. The page receives each frame's average colour and does the pulse maths exactly as in the browser.
- **No vibration anywhere:** shaking the phone moves the finger on the camera and corrupts the reading. The partner's heartbeat and breathing cues are sounds only (and play even with the silent switch on).
- **Breathing cues with your eyes closed:** a few growing taps when the breathing guide turns to *in*, two fading taps when it turns to *out* (switch on with **Close your eyes?** or in Settings → Breathing cues). Needs an Xcode rebuild.

**After installing, check** (pulse screen → settings → technical details): the last line should read
`app camera: wide · 60 fps · exposure locked · ISO … · shutter … ms` once your finger has been on for a second.
If it says `auto` with your finger on, or fps is ~30, tell us.

On **iPhone 16 Pro**, **Use camera** selects the physical 5× telephoto lens directly below the torch. Cover that lens and the torch with one fingertip. Technical details will show `app camera: tele`. On other iPhones that offer **Switch camera**, the app remembers your main or ultra-wide choice.

The app loads the title page, QR scanner, and pulse screen from the server.

- **A change to the web app** (anything in `public/`) reaches the iPhone app once it's on `main` and Cloudflare has redeployed (about a minute). Close the app (swipe it away) and open it again. The app clears its cache on every launch, so it always loads the newest version.
- **Xcode is only needed** when something in `ios/` changes (this shell, the icon), or every 7 days with a free Apple ID.

## First install, or after `ios/` changed

1. Get the code on your Mac. First time: in Xcode, **Integrate → Clone…** (older Xcode: **Source Control → Clone…**), paste `https://github.com/lg689-hii/camhack` and pick `main`. Already cloned: **Integrate → Pull…** (or `git pull` in Terminal) on `main`.
2. Open **`ios/HeartSync.xcodeproj`** (double-click it in Finder).
3. Click the blue **HeartSync** project icon → target **HeartSync** → **Signing & Capabilities** → **Team**: pick your Apple ID (**Add an Account…** if the list is empty).
4. Check that `serverURL` at the top of `HeartSync/HeartSyncApp.swift` matches your Cloudflare address.
5. Plug in the iPhone, choose it at the top of Xcode and press **▶ Run**. It installs over the old app.
   First time on that iPhone: **Settings → Privacy & Security → Developer Mode** on (the phone restarts), then **Settings → General → VPN & Device Management** → trust your developer certificate.

If the old icon still shows after an update, delete the app from the phone and press **Run** again.

## Using it

The app opens on the title page. Tap **Scan the code** and point the camera at your code (A or B) on the big screen. You can swipe right from the left edge to go back to the title page, or use **Settings → Scan a different code**.

With a free Apple ID the app stops opening after 7 days: plug the phone in and press **Run** again. The simulator has no camera, so use a real phone.

## AirPods Pro 3 and Apple Health

Build the app with Xcode 26 or later and a provisioning profile with the HealthKit capability. The AirPods input appears on iPhones running iOS 26 or later when HealthKit is available. The updated phone page must be served at the app’s configured HTTPS address.

1. Wear paired AirPods Pro 3, enable Heart Rate in their iPhone settings, and open a Heart Sync session.
2. Tap **Use AirPods**, then **Start with Apple Health**. Allow heart rate and workout access when iOS asks. Heart Sync starts its own Mind and Body workout.
3. Check that BPM appears on the phone and session display. HealthKit can select another paired heart-rate sensor. Beat animation and audio follow the measured tempo with estimated timing.
4. Tap **End reading** (in an online session, open **Settings → End Apple Health reading**). Heart Sync also ends the workout when you leave the page or background the app. A workout with a reading is saved in Health.

If BPM stays blank, check ear-tip fit, Bluetooth, and Heart Sync’s permissions in Health. You can end the reading and select **Use camera** at any time.
