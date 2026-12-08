import SwiftUI
import MapKit

@main
struct WandelvrijApp: App {
    @StateObject private var hike = HikeManager()
    @StateObject private var store = RouteStore()

    var body: some Scene {
        WindowGroup {
            Group {
                if hike.isActive {
                    HikeView()
                } else if let f = hike.finished {
                    SummaryView(name: f.name, meters: f.meters, duration: f.duration) { hike.finished = nil }
                } else {
                    HomeView()
                }
            }
            .environmentObject(hike)
            .environmentObject(store)
            .onAppear { hike.requestPermissions() }
        }
    }
}

// MARK: - Startscherm

struct HomeView: View {
    @EnvironmentObject var hike: HikeManager
    @EnvironmentObject var store: RouteStore

    var body: some View {
        NavigationStack {
            List {
                Button {
                    hike.start(route: nil)
                } label: {
                    Label("Vrij wandelen", systemImage: "figure.hiking")
                }
                .listItemTint(.green)

                Section("Routes in de buurt") {
                    if store.loading {
                        ProgressView()
                    } else if let e = store.error, store.routes.isEmpty {
                        Text(e).font(.footnote).foregroundStyle(.secondary)
                    }
                    ForEach(store.routes.prefix(30)) { r in
                        NavigationLink(value: r) { RouteRow(route: r, here: hike.location) }
                    }
                }
                Button("Vernieuwen") { Task { await store.load(near: hike.location) } }
                    .font(.footnote)
            }
            .navigationTitle("Wandelvrij")
            .navigationDestination(for: RouteSummary.self) { RouteDetailView(summary: $0) }
            .task {
                // Even wachten op een eerste GPS-fix, dan zoeken.
                for _ in 0..<10 where hike.location == nil { try? await Task.sleep(for: .seconds(1)) }
                await store.load(near: hike.location)
            }
        }
    }
}

struct RouteRow: View {
    let route: RouteSummary
    let here: CLLocation?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(route.name).font(.headline).lineLimit(2)
            HStack(spacing: 6) {
                if let d = route.distance { Text("\(Format.km(d)) km") }
                if route.isLoop { Image(systemName: "arrow.triangle.capsulepath") }
                if let away = route.distanceFrom(here) { Text("· \(Format.km(away)) km weg").foregroundStyle(.secondary) }
            }
            .font(.caption2)
        }
    }
}

// MARK: - Routedetail

struct RouteDetailView: View {
    let summary: RouteSummary
    @EnvironmentObject var hike: HikeManager
    @EnvironmentObject var store: RouteStore
    @State private var route: Route?
    @State private var failed = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text(summary.name).font(.headline)
                if let route {
                    RouteMap(route: route, track: [], height: 110)
                    Text("\(Format.km(route.length)) km").font(.title3.bold())
                    Button { hike.start(route: route) } label: {
                        Label("Start", systemImage: "play.fill").frame(maxWidth: .infinity)
                    }
                    .tint(.green)
                    Button { hike.start(route: route.reversed()) } label: {
                        Label("Start omgekeerd", systemImage: "arrow.uturn.backward")
                    }
                    .font(.footnote)
                } else if failed {
                    Text("Route laden mislukt. Heeft je horloge internet?").font(.footnote)
                } else {
                    ProgressView("Laden…")
                }
            }
        }
        .task {
            do {
                let r = try await store.loadRoute(summary)
                if r.coords.count > 1 { route = r } else { failed = true }
            } catch { failed = true }
        }
    }
}

// MARK: - Tijdens het wandelen

struct HikeView: View {
    @EnvironmentObject var hike: HikeManager
    @State private var page = 0

    var body: some View {
        TabView(selection: $page) {
            StatsPage().tag(0)
            MapPage().tag(1)
            ControlsPage().tag(2)
        }
        .tabViewStyle(.verticalPage)
    }
}

struct StatsPage: View {
    @EnvironmentObject var hike: HikeManager

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            VStack(alignment: .leading, spacing: 4) {
                if let off = hike.offRouteBy {
                    Label("\(Int(off)) m naast de route", systemImage: "exclamationmark.triangle.fill")
                        .font(.footnote.bold()).foregroundStyle(.yellow)
                }
                Text(Format.duration(Date.now.timeIntervalSince(hike.startDate ?? .now)))
                    .font(.system(.title, design: .rounded).monospacedDigit()).foregroundStyle(.green)
                if let rem = hike.remaining {
                    stat("\(Format.km(rem))", "km te gaan")
                    ProgressView(value: hike.progress ?? 0).tint(.orange)
                }
                stat("\(Format.km(hike.walked))", "km gewandeld")
                if let hr = hike.heartRate { stat("\(Int(hr))", "hartslag") }
                if hike.isPaused { Text("Gepauzeerd").font(.footnote).foregroundStyle(.orange) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func stat(_ v: String, _ label: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(v).font(.system(.title3, design: .rounded).monospacedDigit().bold())
            Text(label).font(.caption2).foregroundStyle(.secondary)
        }
    }
}

struct MapPage: View {
    @EnvironmentObject var hike: HikeManager

    var body: some View {
        if let route = hike.route {
            RouteMap(route: route, track: hike.track, height: nil)
        } else {
            Map(initialPosition: .userLocation(fallback: .automatic)) {
                UserAnnotation()
                if hike.track.count > 1 { MapPolyline(coordinates: hike.track).stroke(.blue, lineWidth: 4) }
            }
        }
    }
}

struct ControlsPage: View {
    @EnvironmentObject var hike: HikeManager
    @State private var confirm = false

    var body: some View {
        VStack(spacing: 10) {
            Button { hike.togglePause() } label: {
                Label(hike.isPaused ? "Verder" : "Pauze", systemImage: hike.isPaused ? "play.fill" : "pause.fill").frame(maxWidth: .infinity)
            }
            .tint(.yellow)
            Button(role: .destructive) { confirm = true } label: {
                Label("Stop", systemImage: "stop.fill").frame(maxWidth: .infinity)
            }
            .tint(.red)
        }
        .confirmationDialog("Wandeling stoppen en bewaren?", isPresented: $confirm) {
            Button("Stop en bewaar", role: .destructive) { hike.stop() }
            Button("Verder wandelen", role: .cancel) {}
        }
    }
}

struct RouteMap: View {
    let route: Route
    let track: [CLLocationCoordinate2D]
    let height: CGFloat?

    var body: some View {
        Map(initialPosition: height == nil ? .userLocation(followsHeading: true, fallback: .automatic) : .automatic) {
            MapPolyline(coordinates: route.coords).stroke(.orange, lineWidth: 4)
            if track.count > 1 { MapPolyline(coordinates: track).stroke(.blue, lineWidth: 3) }
            if let s = route.coords.first {
                Annotation("Start", coordinate: s) { Circle().fill(.green).frame(width: 8, height: 8) }
            }
            UserAnnotation()
        }
        .frame(height: height)
        .clipShape(RoundedRectangle(cornerRadius: height == nil ? 0 : 10))
    }
}

struct SummaryView: View {
    let name: String
    let meters: Double
    let duration: TimeInterval
    let done: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: 6) {
                Image(systemName: "checkmark.seal.fill").font(.largeTitle).foregroundStyle(.green)
                Text(name).font(.headline).multilineTextAlignment(.center)
                Text("\(Format.km(meters)) km").font(.title2.bold())
                Text(Format.duration(duration) + " onderweg").foregroundStyle(.secondary)
                Text("Bewaard in Gezondheid/Fitness als wandeltraining.").font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center)
                Button("Klaar", action: done).tint(.green)
            }
        }
    }
}
