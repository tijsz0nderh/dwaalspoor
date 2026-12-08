import Foundation
import CoreLocation

/// Instellingen: wijs naar de plek waar de webapp gehost wordt (bv. GitHub Pages).
enum Config {
    static let baseURL = URL(string: "https://JOUW-GEBRUIKERSNAAM.github.io/wandelvrij/")!
    static let overpassURL = URL(string: "https://overpass-api.de/api/interpreter")!
    static let offRouteMeters: Double = 45
    static let searchRadiusMeters = 6000
}

struct RouteSummary: Identifiable, Hashable {
    enum Source: Hashable { case community(file: String), osm(id: Int) }
    let id: String
    let name: String
    let distance: Double?
    let start: CLLocationCoordinate2D?
    let source: Source
    var isLoop: Bool = false

    static func == (a: RouteSummary, b: RouteSummary) -> Bool { a.id == b.id }
    func hash(into h: inout Hasher) { h.combine(id) }

    func distanceFrom(_ loc: CLLocation?) -> Double? {
        guard let loc, let start else { return nil }
        return loc.distance(from: CLLocation(latitude: start.latitude, longitude: start.longitude))
    }
}

struct Route {
    let name: String
    let coords: [CLLocationCoordinate2D]
    let cumulative: [Double]

    init(name: String, coords: [CLLocationCoordinate2D]) {
        self.name = name
        self.coords = coords
        var c: [Double] = [0]
        for i in 1..<max(1, coords.count) {
            c.append(c[i - 1] + Geo.distance(coords[i - 1], coords[i]))
        }
        self.cumulative = c
    }

    var length: Double { cumulative.last ?? 0 }

    func reversed() -> Route { Route(name: name, coords: coords.reversed()) }
}

enum Geo {
    static func distance(_ a: CLLocationCoordinate2D, _ b: CLLocationCoordinate2D) -> Double {
        CLLocation(latitude: a.latitude, longitude: a.longitude).distance(from: CLLocation(latitude: b.latitude, longitude: b.longitude))
    }

    /// Dichtstbijzijnde punt op de route. `hint` beperkt het zoekvenster rond het vorige segment.
    static func nearest(on route: Route, to p: CLLocationCoordinate2D, hint: Int?) -> (dist: Double, along: Double, index: Int) {
        let n = route.coords.count
        guard n > 1 else { return (.infinity, 0, 0) }
        var lo = 0, hi = n - 1
        if let hint { lo = max(0, hint - 30); hi = min(n - 1, hint + 400) }
        var best: (dist: Double, along: Double, index: Int) = (.infinity, 0, 0)
        var candidates: [(Double, Double, Int)] = []
        let cosLat = cos(p.latitude * .pi / 180)
        func xy(_ c: CLLocationCoordinate2D) -> (Double, Double) {
            ((c.longitude - p.longitude) * .pi / 180 * 6371008.8 * cosLat, (c.latitude - p.latitude) * .pi / 180 * 6371008.8)
        }
        func scan(_ a: Int, _ b: Int) {
            for i in a..<b {
                let A = xy(route.coords[i]), B = xy(route.coords[i + 1])
                let dx = B.0 - A.0, dy = B.1 - A.1
                let len2 = dx * dx + dy * dy
                var t = len2 > 0 ? -(A.0 * dx + A.1 * dy) / len2 : 0
                t = min(1, max(0, t))
                let d = hypot(A.0 + t * dx, A.1 + t * dy)
                let along = route.cumulative[i] + t * (route.cumulative[i + 1] - route.cumulative[i])
                if hint == nil { candidates.append((d, along, i)) }
                if d < best.dist { best = (d, along, i) }
            }
        }
        scan(lo, hi)
        if hint != nil && best.dist > 80 { scan(0, n - 1) }
        // Eerste fix: bij een lus het vroegste even goede punt kiezen (start i.p.v. einde).
        if hint == nil, let first = candidates.first(where: { $0.0 <= best.dist + 15 }) { best = (first.0, first.1, first.2) }
        return best
    }

    /// Losse wegstukken van een OSM-relatie aan elkaar plakken.
    static func chain(_ segments: [[CLLocationCoordinate2D]]) -> [CLLocationCoordinate2D] {
        var segs = segments.filter { $0.count > 1 }
        guard !segs.isEmpty else { return [] }
        var line = segs.removeFirst()
        if let next = segs.first, let s0 = line.first, let e0 = line.last, let n0 = next.first, let n1 = next.last {
            if min(distance(s0, n0), distance(s0, n1)) < min(distance(e0, n0), distance(e0, n1)) { line.reverse() }
        }
        while !segs.isEmpty {
            let end = line.last!
            var bi = 0, rev = false, bd = Double.infinity
            for (i, s) in segs.enumerated() {
                let d1 = distance(end, s.first!), d2 = distance(end, s.last!)
                if d1 < bd { bd = d1; bi = i; rev = false }
                if d2 < bd { bd = d2; bi = i; rev = true }
            }
            var s = segs.remove(at: bi)
            if rev { s.reverse() }
            line += distance(end, s.first!) < 25 ? Array(s.dropFirst()) : s
        }
        return line
    }
}

/// Eenvoudige GPX-lezer (trkpt / rtept).
final class GPXParser: NSObject, XMLParserDelegate {
    private(set) var coords: [CLLocationCoordinate2D] = []

    static func parse(_ data: Data) -> [CLLocationCoordinate2D] {
        let p = GPXParser()
        let x = XMLParser(data: data)
        x.delegate = p
        x.parse()
        return p.coords
    }

    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?, attributes: [String: String] = [:]) {
        guard name == "trkpt" || name == "rtept",
              let la = attributes["lat"].flatMap(Double.init), let lo = attributes["lon"].flatMap(Double.init) else { return }
        coords.append(CLLocationCoordinate2D(latitude: la, longitude: lo))
    }
}
