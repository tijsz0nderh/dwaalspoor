import Foundation
import CoreLocation
import HealthKit
import WatchKit
import WidgetKit

/// Volgt een wandeling: GPS, HealthKit-workout (zodat het blijft lopen met het scherm uit),
/// voortgang op de route, afwijkingswaarschuwing met trilling, en updates voor de complicatie.
@MainActor
final class HikeManager: NSObject, ObservableObject {
    // Publieke toestand voor de schermen
    @Published var location: CLLocation?
    @Published var isActive = false
    @Published var isPaused = false
    @Published var route: Route?
    @Published var track: [CLLocationCoordinate2D] = []
    @Published var walked: Double = 0
    @Published var along: Double = 0
    @Published var offRouteBy: Double?
    @Published var heartRate: Double?
    @Published var startDate: Date?
    @Published var finished: (name: String, meters: Double, duration: TimeInterval)?

    var remaining: Double? { route.map { max(0, $0.length - along) } }
    var progress: Double? { route.map { $0.length > 0 ? min(1, along / $0.length) : 0 } }

    private let locationManager = CLLocationManager()
    private let healthStore = HKHealthStore()
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var routeBuilder: HKWorkoutRouteBuilder?
    private var lastLocation: CLLocation?
    private var hint: Int?
    private var offCount = 0
    private var warned = false
    private var arrived = false
    private var lastWidgetReload = Date.distantPast

    override init() {
        super.init()
        locationManager.delegate = self
        locationManager.desiredAccuracy = kCLLocationAccuracyBest
        locationManager.activityType = .fitness
        locationManager.distanceFilter = 5
    }

    func requestPermissions() {
        locationManager.requestWhenInUseAuthorization()
        locationManager.startUpdatingLocation() // voor "routes in de buurt"
        guard HKHealthStore.isHealthDataAvailable() else { return }
        let share: Set<HKSampleType> = [HKObjectType.workoutType(), HKSeriesType.workoutRoute()]
        let read: Set<HKObjectType> = [HKQuantityType(.heartRate), HKQuantityType(.distanceWalkingRunning), HKQuantityType(.activeEnergyBurned)]
        healthStore.requestAuthorization(toShare: share, read: read) { _, _ in }
    }

    // MARK: Start / stop
    func start(route: Route?) {
        self.route = route
        track = []; walked = 0; along = 0; hint = nil; offCount = 0; warned = false; arrived = false
        offRouteBy = nil; lastLocation = nil; finished = nil
        startDate = .now
        isActive = true; isPaused = false

        let config = HKWorkoutConfiguration()
        config.activityType = .hiking
        config.locationType = .outdoor
        do {
            let s = try HKWorkoutSession(healthStore: healthStore, configuration: config)
            let b = s.associatedWorkoutBuilder()
            b.dataSource = HKLiveWorkoutDataSource(healthStore: healthStore, workoutConfiguration: config)
            s.delegate = self
            b.delegate = self
            session = s; builder = b
            routeBuilder = HKWorkoutRouteBuilder(healthStore: healthStore, device: nil)
            s.startActivity(with: .now)
            b.beginCollection(withStart: .now) { _, _ in }
        } catch {
            // Zonder HealthKit werkt volgen nog, maar enkel met het scherm aan.
            session = nil; builder = nil
        }
        locationManager.allowsBackgroundLocationUpdates = true
        locationManager.startUpdatingLocation()
        WKInterfaceDevice.current().play(.start)
        publish(force: true)
    }

    func togglePause() {
        isPaused.toggle()
        if isPaused { session?.pause() } else { session?.resume(); lastLocation = nil }
        WKInterfaceDevice.current().play(isPaused ? .stop : .start)
    }

    func stop() {
        let name = route?.name ?? "Vrije wandeling"
        let duration = Date.now.timeIntervalSince(startDate ?? .now)
        let meters = walked
        isActive = false
        locationManager.allowsBackgroundLocationUpdates = false
        session?.end()
        let b = builder, rb = routeBuilder
        b?.endCollection(withEnd: .now) { _, _ in
            b?.finishWorkout { workout, _ in
                guard let workout else { return }
                rb?.finishRoute(with: workout, metadata: nil) { _, _ in }
            }
        }
        builder = nil; session = nil; routeBuilder = nil
        WKInterfaceDevice.current().play(.success)
        finished = (name, meters, duration)
        var snap = SharedState.load()
        snap.isActive = false
        snap.lastHikeName = name
        snap.lastHikeMeters = meters
        snap.lastHikeDate = .now
        snap.updatedAt = .now
        SharedState.save(snap)
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: Locatie verwerken
    fileprivate func handle(_ loc: CLLocation) {
        location = loc
        guard isActive, !isPaused, loc.horizontalAccuracy >= 0, loc.horizontalAccuracy < 50 else { return }
        if let last = lastLocation {
            let d = loc.distance(from: last)
            let dt = loc.timestamp.timeIntervalSince(last.timestamp)
            if d < 4 { return }
            if dt > 0, d / dt > 8 { return } // onrealistisch
            walked += d
        }
        lastLocation = loc
        track.append(loc.coordinate)
        routeBuilder?.insertRouteData([loc]) { _, _ in }
        if let route { guide(route, loc.coordinate) }
        publish()
    }

    private func guide(_ route: Route, _ p: CLLocationCoordinate2D) {
        let n = Geo.nearest(on: route, to: p, hint: hint)
        hint = n.index
        if n.dist < Config.offRouteMeters, n.along > along, along < 50 || n.along - along < 400 {
            along = n.along
        }
        if n.dist > Config.offRouteMeters {
            offCount += 1
            if offCount >= 3 {
                offRouteBy = n.dist
                if !warned { warned = true; WKInterfaceDevice.current().play(.retry) }
            }
        } else {
            if warned { WKInterfaceDevice.current().play(.directionUp) }
            offCount = 0; warned = false; offRouteBy = nil
        }
        if !arrived, let rem = remaining, rem < 40, along > route.length * 0.8 {
            arrived = true
            WKInterfaceDevice.current().play(.success)
        }
    }

    /// Schrijft de toestand weg voor de complicatie (max. ± 1x per minuut herladen).
    private func publish(force: Bool = false) {
        var snap = SharedState.load()
        snap.isActive = isActive
        snap.routeName = route?.name
        snap.walkedMeters = walked
        snap.remainingMeters = remaining
        snap.progress = progress
        snap.startedAt = startDate
        snap.offRoute = offRouteBy != nil
        snap.updatedAt = .now
        SharedState.save(snap)
        if force || Date.now.timeIntervalSince(lastWidgetReload) > 60 {
            lastWidgetReload = .now
            WidgetCenter.shared.reloadAllTimelines()
        }
    }
}

extension HikeManager: CLLocationManagerDelegate {
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        Task { @MainActor in
            for l in locations { self.handle(l) }
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            if manager.authorizationStatus == .authorizedWhenInUse || manager.authorizationStatus == .authorizedAlways {
                manager.startUpdatingLocation()
            }
        }
    }
}

extension HikeManager: HKWorkoutSessionDelegate, HKLiveWorkoutBuilderDelegate {
    nonisolated func workoutSession(_ s: HKWorkoutSession, didChangeTo to: HKWorkoutSessionState, from: HKWorkoutSessionState, date: Date) {}
    nonisolated func workoutSession(_ s: HKWorkoutSession, didFailWithError error: Error) {}
    nonisolated func workoutBuilderDidCollectEvent(_ b: HKLiveWorkoutBuilder) {}
    nonisolated func workoutBuilder(_ b: HKLiveWorkoutBuilder, didCollectDataOf types: Set<HKSampleType>) {
        let hrType = HKQuantityType(.heartRate)
        guard types.contains(hrType), let stats = b.statistics(for: hrType) else { return }
        let bpm = stats.mostRecentQuantity()?.doubleValue(for: .count().unitDivided(by: .minute()))
        Task { @MainActor in self.heartRate = bpm }
    }
}
