import Foundation
import HealthKit

/// One foreground workout per request. All mutable state lives on the main actor.
@available(iOS 26.0, *)
@MainActor
final class HealthPulse: NSObject, HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
    private let store = HKHealthStore()
    private let heartRate = HKQuantityType(.heartRate)
    private let report: ([String: Any]) -> Void
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var collecting = false
    private var stopped = false
    private var lastSample: Date?
    private var startedAt = Date()

    init(report: @escaping ([String: Any]) -> Void) { self.report = report }

    func start() async {
        guard !stopped else { return }
        do {
            let workout = HKObjectType.workoutType()
            try await store.requestAuthorization(toShare: [workout], read: [workout, heartRate])
            guard !stopped else { return }
            guard store.authorizationStatus(for: workout) == .sharingAuthorized else {
                stop(message: "Allow Heart Sync to record workouts in Apple Health, then try again.")
                return
            }
            let config = HKWorkoutConfiguration()
            config.activityType = .mindAndBody
            config.locationType = .unknown
            let newSession = try HKWorkoutSession(healthStore: store, configuration: config)
            let newBuilder = newSession.associatedWorkoutBuilder()
            let source = HKLiveWorkoutDataSource(healthStore: store, workoutConfiguration: config)
            source.enableCollection(for: heartRate, predicate: nil)
            newBuilder.dataSource = source
            newBuilder.delegate = self
            newSession.delegate = self
            session = newSession
            builder = newBuilder
            startedAt = Date()
            newSession.startActivity(with: startedAt)
            try await newBuilder.beginCollection(at: startedAt)
            collecting = true
            if stopped { finishCollection(); return }
            report(["state": "listening"])
        } catch {
            stop(message: error.localizedDescription)
        }
    }

    func stop(message: String? = nil) {
        guard !stopped else { return }
        stopped = true
        if let session, session.state != .ended { session.end() }
        if collecting { finishCollection() }
        report(["state": "ended", "message": message ?? "Apple Health reading ended."])
    }

    private func finishCollection() {
        guard let builder else { return }
        self.builder = nil
        let save = lastSample != nil
        Task {
            do {
                try await builder.endCollection(at: Date())
                if save { _ = try await builder.finishWorkout() }
                else { builder.discardWorkout() }
            } catch {
                builder.discardWorkout()
                NSLog("Heart Sync could not finish the workout: %@", error.localizedDescription)
            }
        }
    }

    nonisolated func workoutBuilder(_ workoutBuilder: HKLiveWorkoutBuilder, didCollectDataOf types: Set<HKSampleType>) {
        Task { @MainActor in
            guard !stopped, builder === workoutBuilder, types.contains(heartRate),
                  let stats = workoutBuilder.statistics(for: heartRate),
                  let date = stats.mostRecentQuantityDateInterval()?.end,
                  date >= startedAt, date > (lastSample ?? .distantPast),
                  let quantity = stats.mostRecentQuantity() else { return }
            let bpm = quantity.doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
            guard bpm.isFinite, bpm > 0 else { return }
            lastSample = date
            report(["state": "sample", "bpm": bpm, "time": date.timeIntervalSince1970 * 1000])
        }
    }

    nonisolated func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: Error) {
        Task { @MainActor in stop(message: error.localizedDescription) }
    }

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState,
                                    from fromState: HKWorkoutSessionState, date: Date) {
        if toState == .ended || toState == .stopped || toState == .paused {
            Task { @MainActor in stop(message: "The Apple Health workout stopped. You can start another reading.") }
        }
    }
}
