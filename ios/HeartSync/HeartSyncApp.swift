// Heart Sync iPhone app: a native shell around the phone web page.
// Everything you see (title page, scanner, pulse screen) comes from the
// server, so pushing to main updates the app: just close and reopen it.
// Rebuild in Xcode only when this file or the icon changes. See ios/README.md.
//
// What the native part adds over Safari (see PulseCamera below):
//  - the pulse camera runs natively at 60 fps with the torch on, and LOCKS
//    exposure / ISO / white balance / focus once the finger is on, so the
//    camera stops re-adjusting (those adjustments show up as steps in the
//    signal). The web page gets each frame's average colour and does all
//    the pulse maths exactly as before (public/ppg.js).
//  - the page's sounds (partner's heartbeat, breathing tone) play even with
//    the silent switch on. No vibration anywhere: shaking the phone moves
//    the finger on the camera and corrupts the reading.
//
// Bridge (web page <-> app):
//   page -> app: window.webkit.messageHandlers.heartsync.postMessage(
//                {cmd: 'start', lens: 'wide'|'ultra'|'tele'} | {cmd: 'stop'})
//   app -> page: window.heartSyncNative.frames([[t_ms, r, g, b, coverage, saturatedRed], ...])
//                window.heartSyncNative.status({lens, fps, exposure, iso, shutterMs, torch, lenses})

import SwiftUI
import WebKit
import AVFoundation
import UIKit
import HealthKit
import Darwin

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
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        PhoneWebView(url: URL(string: "\(serverURL)/phone")!, chrome: chrome)
            .ignoresSafeArea()                      // the page handles the notch and home bar itself
            .background(Color(uiColor: night))
            .preferredColorScheme(chrome.dark ? .dark : .light)
            .onAppear {
                UIApplication.shared.isIdleTimerDisabled = true                // keep the screen on
                // the partner's heartbeat sound plays even with the silent switch on,
                // and mixes with other audio instead of stopping it
                try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
                try? AVAudioSession.sharedInstance().setActive(true)
            }
            .onChange(of: scenePhase) { phase in
                if phase != .active { PulseCamera.shared.stop() }          // iOS stops the camera anyway
            }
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

        // tell the page it's inside the app, and let it talk to us
        let healthAvailable: Bool
        if #available(iOS 26.0, *) { healthAvailable = HKHealthStore.isHealthDataAvailable() }
        else { healthAvailable = false }
        let fixedLensFlag = PulseCamera.fixedPulseLens.map { ", fixedPulseLens: '\($0)'" } ?? ""
        let flag = "window.heartSyncNative = Object.assign(window.heartSyncNative || {}, { available: true, version: 2, healthAvailable: \(healthAvailable)\(fixedLensFlag) });"
        config.userContentController.addUserScript(WKUserScript(source: flag, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(WeakScriptHandler(context.coordinator), name: "heartsync")

        let web = WKWebView(frame: .zero, configuration: config)
        web.uiDelegate = context.coordinator
        web.navigationDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = night
        web.scrollView.backgroundColor = night
        web.underPageBackgroundColor = night
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never  // let the page's safe-area padding do the work
        web.allowsBackForwardNavigationGestures = true          // swipe back from the pulse screen to the title page
        context.coordinator.web = web
        NotificationCenter.default.addObserver(context.coordinator, selector: #selector(Coordinator.stopHealth),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
        PulseCamera.shared.web = web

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

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.stopHealth()
        NotificationCenter.default.removeObserver(coordinator)
    }

    @MainActor
    final class Coordinator: NSObject, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
        private var workoutID: String?
        private var endWorkout: (() -> Void)?
        @objc func stopHealth() {
            let stop = endWorkout
            workoutID = nil
            endWorkout = nil
            stop?()
        }

        var themeWatch: NSKeyValueObservation?
        weak var web: WKWebView?

        // Let the page use the camera without asking a second time
        // (iOS already asked once, using the Camera Usage Description).
        func webView(_ webView: WKWebView,
                     requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo,
                     type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(.grant)
        }

        // a new page (e.g. back to the title page / QR scanner) needs the camera: stop ours
        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            stopHealth()
            PulseCamera.shared.stop()
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { stopHealth() }

        // messages from the page
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any], let cmd = body["cmd"] as? String else { return }
            if cmd == "healthStart" || cmd == "healthStop" {
                let origin = message.frameInfo.securityOrigin
                guard message.frameInfo.isMainFrame, origin.protocol == "https",
                      origin.host == URL(string: serverURL)?.host, origin.port == 0 || origin.port == 443,
                      let id = body["id"] as? String, UUID(uuidString: id) != nil,
                      #available(iOS 26.0, *) else { return }
                if cmd == "healthStop", workoutID != id { return }
                stopHealth()
                guard cmd == "healthStart", HKHealthStore.isHealthDataAvailable() else { return }
                let workout = HealthPulse { [weak self] data in
                    guard let web = self?.web, web.url?.host == origin.host, web.url?.scheme == "https" else { return }
                    web.callAsyncJavaScript("if (location.origin === allowed) window.heartSyncNative?.healthUpdate?.(id, data)",
                                            arguments: ["id": id, "data": data, "allowed": serverURL], in: nil, in: .page, completionHandler: nil)
                }
                workoutID = id
                endWorkout = { workout.stop() }
                Task { await workout.start() }
                return
            }
            switch cmd {
            case "start":
                PulseCamera.shared.start(lens: (body["lens"] as? String) ?? "wide")
            case "stop":
                PulseCamera.shared.stop()
            // "haptic" is ignored on purpose: no vibration anywhere, because
            // shaking the phone moves the finger on the camera and corrupts the pulse
            default:
                break
            }
        }
    }
}

// WKUserContentController keeps a strong reference to its handlers; go through
// a weak wrapper so the coordinator can be released.
final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        target?.userContentController(c, didReceive: m)
    }
}

// MARK: - Native pulse camera

final class PulseCamera: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    static let shared = PulseCamera()
    static let fixedPulseLens: String? = {
        var info = utsname()
        guard uname(&info) == 0 else { return nil }
        let model = withUnsafeBytes(of: &info.machine) {
            String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self)
        }
        // On the iPhone 16 Pro the physical 5× telephoto sits directly below the torch.
        return model == "iPhone17,1" ? "tele" : nil
    }()
    weak var web: WKWebView?

    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "heartsync.session")
    private let videoQueue = DispatchQueue(label: "heartsync.video", qos: .userInteractive)
    private var device: AVCaptureDevice?
    private var torchDevice: AVCaptureDevice?
    private var running = false
    private var lensName = "wide"

    // finger + exposure lock state (touched only on videoQueue)
    private var fingerSince: Double? = nil
    private var fingerLostSince: Double? = nil
    private var locked = false

    // frames waiting to be sent to the page (videoQueue)
    private var batch: [[Double]] = []
    private var lastStatus: Double = 0
    private var frameTimes: [Double] = []
    private var statusTorchDevice: AVCaptureDevice?

    func start(lens: String) {
        AVCaptureDevice.requestAccess(for: .video) { ok in
            guard ok else { self.videoQueue.async { self.status(extra: ["error": "camera permission denied"]) }; return }
            self.sessionQueue.async { self.configureAndRun(lens: lens) }
        }
    }

    func stop() {
        sessionQueue.async {
            guard self.running else { return }
            self.turnOffTorch(on: Self.fixedPulseLens == nil ? self.device : self.torchDevice)
            self.session.stopRunning()
            self.running = false
            self.videoQueue.async { self.fingerSince = nil; self.fingerLostSince = nil; self.locked = false; self.batch = [] }
        }
    }

    private func turnOffTorch(on device: AVCaptureDevice?) {
        guard let device, device.hasTorch, (try? device.lockForConfiguration()) != nil else { return }
        device.torchMode = .off
        device.unlockForConfiguration()
    }

    private func configureAndRun(lens: String) {
        let fixedLens = Self.fixedPulseLens
        if running {
            if fixedLens != nil { turnOffTorch(on: torchDevice) }
            session.stopRunning()
            running = false
        }
        let requestedLens = fixedLens ?? (lens == "ultra" ? "ultra" : "wide")
        let wanted: AVCaptureDevice.DeviceType
        switch requestedLens {
        case "tele": wanted = .builtInTelephotoCamera
        case "ultra": wanted = .builtInUltraWideCamera
        default: wanted = .builtInWideAngleCamera
        }
        let preferred = AVCaptureDevice.default(wanted, for: .video, position: .back)
        let wideFallback = fixedLens == nil && wanted != .builtInWideAngleCamera
        guard let dev = preferred ?? (wideFallback ? AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) : nil) else {
            let error = fixedLens == nil ? "no back camera" : "telephoto camera unavailable"
            videoQueue.async { self.status(extra: ["error": error]) }
            return
        }
        lensName = preferred == nil ? "wide" : requestedLens
        device = dev

        session.beginConfiguration()
        for input in session.inputs { session.removeInput(input) }
        for output in session.outputs { session.removeOutput(output) }
        guard let input = try? AVCaptureDeviceInput(device: dev), session.canAddInput(input) else {
            session.commitConfiguration(); videoQueue.async { self.status(extra: ["error": "camera input failed"]) }; return
        }
        session.addInput(input)
        let output = AVCaptureVideoDataOutput()
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: videoQueue)
        if session.canAddOutput(output) { session.addOutput(output) }
        if let conn = output.connection(with: .video), conn.isVideoStabilizationSupported {
            conn.preferredVideoStabilizationMode = .off      // stabilisation crops and shifts: off
        }
        session.commitConfiguration()

        // a small format that can do 60 fps (smallest area that still has some detail)
        let fps = configureFormat(dev, fps: 60)

        do {
            try dev.lockForConfiguration()
            if dev.isExposureModeSupported(.continuousAutoExposure) { dev.exposureMode = .continuousAutoExposure }
            if dev.isWhiteBalanceModeSupported(.continuousAutoWhiteBalance) { dev.whiteBalanceMode = .continuousAutoWhiteBalance }
            // focus doesn't matter with a finger on the lens; lock it so it doesn't hunt
            if dev.isFocusModeSupported(.locked) {
                if dev.isLockingFocusWithCustomLensPositionSupported { dev.setFocusModeLocked(lensPosition: 0.0, completionHandler: nil) }
                else { dev.focusMode = .locked }
            }
            if dev.isLowLightBoostSupported { dev.automaticallyEnablesLowLightBoostWhenAvailable = false }
            if dev.activeFormat.isVideoHDRSupported {
                dev.automaticallyAdjustsVideoHDREnabled = false
                dev.isVideoHDREnabled = false
            }
            dev.unlockForConfiguration()
        } catch {}

        session.startRunning()
        running = true
        // torch on after the session is running (more reliable)
        if fixedLens != nil {
            torchDevice = nil
            if !enableTorch(on: dev) {
                // The main camera can request the shared LED while the telephoto captures.
                _ = enableTorch(on: AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back))
            }
        } else if dev.hasTorch, (try? dev.lockForConfiguration()) != nil {
            try? dev.setTorchModeOn(level: AVCaptureDevice.maxAvailableTorchLevel)
            dev.unlockForConfiguration()
        }
        videoQueue.async { [torchDevice] in
            self.statusTorchDevice = torchDevice
            self.fingerSince = nil; self.fingerLostSince = nil; self.locked = false; self.frameTimes = []
            self.status(extra: ["requestedFps": fps])
        }
    }

    private func enableTorch(on device: AVCaptureDevice?) -> Bool {
        guard let device, device.hasTorch else { return false }
        torchDevice = device
        guard device.isTorchAvailable, device.isTorchModeSupported(.on) else { return false }
        do {
            try device.lockForConfiguration()
            defer { device.unlockForConfiguration() }
            try device.setTorchModeOn(level: AVCaptureDevice.maxAvailableTorchLevel)
            return true
        } catch {
            return false
        }
    }

    @discardableResult
    private func configureFormat(_ dev: AVCaptureDevice, fps: Double) -> Double {
        var best: AVCaptureDevice.Format? = nil
        var bestArea = Int32.max
        let requiresMinimumFrameRate = Self.fixedPulseLens != nil
        for f in dev.formats {
            let dims = CMVideoFormatDescriptionGetDimensions(f.formatDescription)
            guard dims.width >= 320, f.videoSupportedFrameRateRanges.contains(where: {
                $0.maxFrameRate >= fps && (!requiresMinimumFrameRate || $0.minFrameRate <= fps)
            }) else { continue }
            let area = dims.width * dims.height
            if area < bestArea { best = f; bestArea = area }
        }
        guard let fmt = best, (try? dev.lockForConfiguration()) != nil else { return 30 }
        dev.activeFormat = fmt
        let d = CMTime(value: 1, timescale: CMTimeScale(fps))
        dev.activeVideoMinFrameDuration = d
        dev.activeVideoMaxFrameDuration = d
        dev.unlockForConfiguration()
        return fps
    }

    // Lock exposure, ISO, white balance once the finger has been on for 1 s
    // (so they were chosen WITH the finger on). If red is clipping at that
    // moment, shorten the exposure a little first. Unlock when the finger
    // has been off for 1 s, so the next placement re-adjusts.
    private func updateLock(now: Double, finger: Bool, satRed: Double) {
        guard let dev = device else { return }
        if finger {
            fingerLostSince = nil
            if fingerSince == nil { fingerSince = now }
            if !locked, let since = fingerSince, now - since > 1.0 {
                locked = true
                sessionQueue.async {
                    guard (try? dev.lockForConfiguration()) != nil else { return }
                    if satRed > 0.3, dev.isExposureModeSupported(.custom) {
                        let minD = dev.activeFormat.minExposureDuration
                        let shorter = CMTimeMultiplyByFloat64(dev.exposureDuration, multiplier: 0.6)
                        let dur = CMTimeCompare(shorter, minD) < 0 ? minD : shorter
                        dev.setExposureModeCustom(duration: dur, iso: dev.iso, completionHandler: nil)
                    } else if dev.isExposureModeSupported(.locked) {
                        dev.exposureMode = .locked
                    }
                    if dev.isWhiteBalanceModeSupported(.locked) { dev.whiteBalanceMode = .locked }
                    dev.unlockForConfiguration()
                }
            }
        } else {
            fingerSince = nil
            if fingerLostSince == nil { fingerLostSince = now }
            if locked, let lost = fingerLostSince, now - lost > 1.0 {
                locked = false
                sessionQueue.async {
                    guard (try? dev.lockForConfiguration()) != nil else { return }
                    if dev.isExposureModeSupported(.continuousAutoExposure) { dev.exposureMode = .continuousAutoExposure }
                    if dev.isWhiteBalanceModeSupported(.continuousAutoWhiteBalance) { dev.whiteBalanceMode = .continuousAutoWhiteBalance }
                    dev.unlockForConfiguration()
                }
            }
        }
    }

    // one frame -> average colour of the middle of the picture
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let px = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        CVPixelBufferLockBaseAddress(px, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(px, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(px) else { return }
        let w = CVPixelBufferGetWidth(px), h = CVPixelBufferGetHeight(px)
        let rowBytes = CVPixelBufferGetBytesPerRow(px)
        let p = base.assumingMemoryBound(to: UInt8.self)

        var sr = 0, sg = 0, sb = 0, n = 0, red = 0, satR = 0
        let step = max(2, min(w, h) / 40)           // ~40x40 samples, like the web page
        var y = h / 8
        while y < h - h / 8 {
            var x = w / 8
            let row = p + y * rowBytes
            while x < w - w / 8 {
                let b = Int(row[x * 4]), g = Int(row[x * 4 + 1]), r = Int(row[x * 4 + 2])   // BGRA
                sr += r; sg += g; sb += b; n += 1
                if r > 40 && r * 10 > 16 * g && r * 10 > 16 * b { red += 1 }              // looks like lit skin
                if r >= 250 { satR += 1 }
                x += step
            }
            y += step
        }
        guard n > 0 else { return }
        let r = Double(sr) / Double(n), g = Double(sg) / Double(n), b = Double(sb) / Double(n)
        let coverage = Double(red) / Double(n), sat = Double(satR) / Double(n)

        // frame time on the same clock as the page (ms since 1970)
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        let hostNow = CMClockGetTime(CMClockGetHostTimeClock()).seconds
        let tMs = (Date().timeIntervalSince1970 - (hostNow - pts)) * 1000

        let finger = r > 40 && r > 1.6 * g && r > 1.6 * b && coverage > 0.8
        updateLock(now: tMs / 1000, finger: finger, satRed: sat)

        frameTimes.append(tMs)
        if frameTimes.count > 61 { frameTimes.removeFirst() }
        batch.append([(tMs * 10).rounded() / 10, (r * 100).rounded() / 100, (g * 100).rounded() / 100,
                      (b * 100).rounded() / 100, (coverage * 1000).rounded() / 1000, (sat * 1000).rounded() / 1000])
        if batch.count >= 3 {                        // ~20 calls/s into the page
            let json = (try? JSONSerialization.data(withJSONObject: batch)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
            batch.removeAll(keepingCapacity: true)
            DispatchQueue.main.async { [weak self] in
                self?.web?.evaluateJavaScript("window.heartSyncNative && window.heartSyncNative.frames && window.heartSyncNative.frames(\(json))", completionHandler: nil)
            }
        }
        if tMs - lastStatus > 1000 { lastStatus = tMs; status(extra: [:]) }
    }

    // call on videoQueue only (reads the frame timing and lock state)
    private func status(extra: [String: Any]) {
        let fixedLens = Self.fixedPulseLens
        var s: [String: Any] = ["lens": lensName, "exposure": locked ? "locked" : "auto"]
        if frameTimes.count > 10, let first = frameTimes.first, let last = frameTimes.last, last > first {
            s["fps"] = (Double(frameTimes.count - 1) / ((last - first) / 1000) * 10).rounded() / 10
        }
        if let d = device {
            s["iso"] = Int(d.iso)
            s["shutterMs"] = (d.exposureDuration.seconds * 10000).rounded() / 10
            if fixedLens == nil {
                s["torch"] = d.hasTorch ? (d.torchMode == .on ? "on" : "off") : "none"
            }
        }
        if let fixedLens {
            s["torch"] = statusTorchDevice.map { $0.isTorchActive ? "on" : "off" } ?? "none"
            s["lenses"] = [fixedLens]
        } else {
            let hasUltra = AVCaptureDevice.default(.builtInUltraWideCamera, for: .video, position: .back) != nil
            s["lenses"] = hasUltra ? ["wide", "ultra"] : ["wide"]
        }
        for (k, v) in extra { s[k] = v }
        let json = (try? JSONSerialization.data(withJSONObject: s)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        DispatchQueue.main.async { [weak self] in
            self?.web?.evaluateJavaScript("window.heartSyncNative && window.heartSyncNative.status && window.heartSyncNative.status(\(json))", completionHandler: nil)
        }
    }
}
