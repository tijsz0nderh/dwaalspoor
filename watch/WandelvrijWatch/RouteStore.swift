import Foundation
import CoreLocation

/// Haalt routes op: gemeenschapsroutes (zelfde lijst als de webapp) en wandelroutes van OpenStreetMap in de buurt.
@MainActor
final class RouteStore: ObservableObject {
    @Published var routes: [RouteSummary] = []
    @Published var loading = false
    @Published var error: String?

    func load(near location: CLLocation?) async {
        loading = true
        error = nil
        defer { loading = false }
        async let community = loadCommunity()
        async let osm = loadOSMIfPossible(location)
        var all = await community
        all += await osm
        if let location {
            all.sort { ($0.distanceFrom(location) ?? .infinity) < ($1.distanceFrom(location) ?? .infinity) }
        }
        routes = all
        if all.isEmpty { error = location == nil ? "Wacht op GPS om routes in de buurt te zoeken." : "Geen routes gevonden in de buurt." }
    }

    // MARK: Gemeenschap
    private struct Index: Decodable {
        struct Item: Decodable { let id: String; let file: String; let name: String; let distance: Double?; let start: [Double]?; let loop: Bool? }
        let routes: [Item]
    }

    private func loadCommunity() async -> [RouteSummary] {
        let url = Config.baseURL.appendingPathComponent("routes/index.json")
        guard let res = try? await URLSession.shared.data(from: url),
              let idx = try? JSONDecoder().decode(Index.self, from: res.0) else { return [] }
        return idx.routes.map {
            RouteSummary(id: "com-\($0.id)", name: $0.name, distance: $0.distance,
                         start: $0.start.flatMap { $0.count == 2 ? CLLocationCoordinate2D(latitude: $0[0], longitude: $0[1]) : nil },
                         source: .community(file: $0.file), isLoop: $0.loop ?? false)
        }
    }

    // MARK: OpenStreetMap
    private struct OverpassResponse: Decodable {
        struct Element: Decodable {
            struct Center: Decodable { let lat: Double; let lon: Double }
            struct Member: Decodable { let type: String; let ref: Int; let role: String?; let geometry: [Center?]? }
            let type: String
            let id: Int
            let tags: [String: String]?
            let center: Center?
            let members: [Member]?
        }
        let elements: [Element]
    }

    private func overpass(_ query: String) async throws -> OverpassResponse {
        var req = URLRequest(url: Config.overpassURL)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.httpBody = ("data=" + (query.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")).data(using: .utf8)
        req.timeoutInterval = 40
        let (data, _) = try await URLSession.shared.data(for: req)
        return try JSONDecoder().decode(OverpassResponse.self, from: data)
    }

    private func loadOSMIfPossible(_ loc: CLLocation?) async -> [RouteSummary] {
        guard let loc else { return [] }
        return await loadOSM(near: loc)
    }

    private func loadOSM(near loc: CLLocation) async -> [RouteSummary] {
        let c = loc.coordinate
        let q = "[out:json][timeout:25];relation[\"type\"=\"route\"][\"route\"~\"^(hiking|foot|walking)$\"](around:\(Config.searchRadiusMeters),\(c.latitude),\(c.longitude));out tags center 60;"
        guard let res = try? await overpass(q) else { return [] }
        return res.elements.compactMap { e -> RouteSummary? in
            guard let t = e.tags, let name = t["name"] ?? t["ref"] else { return nil }
            if name.range(of: #"^\d{1,3}\s*[-–]\s*\d{1,3}$"#, options: .regularExpression) != nil { return nil }
            let km = Double((t["distance"] ?? "").replacingOccurrences(of: ",", with: "."))
            return RouteSummary(id: "osm-\(e.id)", name: name, distance: km.map { $0 * 1000 },
                                start: e.center.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) },
                                source: .osm(id: e.id), isLoop: t["roundtrip"] == "yes")
        }
    }

    // MARK: Volledige route laden
    func loadRoute(_ s: RouteSummary) async throws -> Route {
        switch s.source {
        case .community(let file):
            let (data, _) = try await URLSession.shared.data(from: Config.baseURL.appendingPathComponent("routes/\(file)"))
            return Route(name: s.name, coords: GPXParser.parse(data))
        case .osm(let id):
            let res = try await overpass("[out:json][timeout:40];relation(\(id));out geom;rel(r);out geom;")
            let rels = Dictionary(res.elements.filter { $0.type == "relation" }.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            var segs: [[CLLocationCoordinate2D]] = []
            func collect(_ r: OverpassResponse.Element, depth: Int) {
                for m in r.members ?? [] {
                    if m.type == "way", let g = m.geometry {
                        segs.append(g.compactMap { $0.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) } })
                    } else if m.type == "relation", depth < 2, let sub = rels[m.ref] {
                        collect(sub, depth: depth + 1)
                    }
                }
            }
            if let main = rels[id] { collect(main, depth: 0) }
            return Route(name: s.name, coords: Geo.chain(segs))
        }
    }
}
