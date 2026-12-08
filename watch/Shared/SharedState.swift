import Foundation

/// Gedeelde toestand tussen de Watch-app en de widget/complicatie (via een App Group).
/// Pas de App Group aan in beide targets als je een eigen bundel-ID gebruikt.
enum SharedState {
    static let appGroup = "group.org.wandelvrij"
    private static var defaults: UserDefaults { UserDefaults(suiteName: appGroup) ?? .standard }

    struct Snapshot: Codable {
        var isActive: Bool
        var routeName: String?
        var walkedMeters: Double
        var remainingMeters: Double?
        var progress: Double?          // 0...1, nil bij vrije wandeling
        var startedAt: Date?
        var offRoute: Bool
        var updatedAt: Date
        // Laatste afgeronde wandeling (voor als er niets actief is)
        var lastHikeName: String?
        var lastHikeMeters: Double?
        var lastHikeDate: Date?

        static let empty = Snapshot(isActive: false, routeName: nil, walkedMeters: 0, remainingMeters: nil, progress: nil,
                                    startedAt: nil, offRoute: false, updatedAt: .now,
                                    lastHikeName: nil, lastHikeMeters: nil, lastHikeDate: nil)
    }

    static func load() -> Snapshot {
        guard let data = defaults.data(forKey: "snapshot"),
              let s = try? JSONDecoder().decode(Snapshot.self, from: data) else { return .empty }
        return s
    }

    static func save(_ s: Snapshot) {
        if let data = try? JSONEncoder().encode(s) { defaults.set(data, forKey: "snapshot") }
    }
}

enum Format {
    static func km(_ m: Double, digits: Int = 1) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "nl_BE")
        f.minimumFractionDigits = digits
        f.maximumFractionDigits = digits
        return f.string(from: NSNumber(value: m / 1000)) ?? "0"
    }

    static func duration(_ s: TimeInterval) -> String {
        let t = Int(max(0, s))
        return String(format: "%d:%02d", t / 3600, (t % 3600) / 60)
    }
}
