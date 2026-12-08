import WidgetKit
import SwiftUI

// Complicatie / widget voor de wijzerplaat en de Smart Stack.
// Toont tijdens een wandeling de resterende afstand, anders je laatste wandeling.

struct HikeEntry: TimelineEntry {
    let date: Date
    let snap: SharedState.Snapshot
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> HikeEntry {
        var s = SharedState.Snapshot.empty
        s.isActive = true; s.routeName = "Bosroute"; s.walkedMeters = 3200; s.remainingMeters = 4100; s.progress = 0.44
        return HikeEntry(date: .now, snap: s)
    }

    func getSnapshot(in context: Context, completion: @escaping (HikeEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : HikeEntry(date: .now, snap: SharedState.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<HikeEntry>) -> Void) {
        let snap = SharedState.load()
        // Tijdens een wandeling vaker verversen; de app vraagt zelf ook om te herladen.
        let next = Date.now.addingTimeInterval(snap.isActive ? 5 * 60 : 60 * 60)
        completion(Timeline(entries: [HikeEntry(date: .now, snap: snap)], policy: .after(next)))
    }
}

struct WidgetView: View {
    @Environment(\.widgetFamily) var family
    let entry: HikeEntry
    private var s: SharedState.Snapshot { entry.snap }

    var body: some View {
        switch family {
        case .accessoryCircular: circular
        case .accessoryInline: inline
        case .accessoryCorner: corner
        default: rectangular
        }
    }

    @ViewBuilder private var circular: some View {
        if s.isActive, let p = s.progress {
            Gauge(value: p) {
                Image(systemName: "figure.hiking")
            } currentValueLabel: {
                Text(Format.km(s.remainingMeters ?? 0))
            }
            .gaugeStyle(.accessoryCircularCapacity)
            .tint(s.offRoute ? .yellow : .orange)
        } else if s.isActive {
            VStack(spacing: 0) {
                Image(systemName: "figure.hiking")
                Text(Format.km(s.walkedMeters)).font(.system(.body, design: .rounded).bold())
            }
        } else {
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "figure.hiking").font(.title3)
            }
        }
    }

    private var inline: some View {
        Group {
            if s.isActive, let rem = s.remainingMeters {
                Text("\(Image(systemName: "figure.hiking")) \(Format.km(rem)) km te gaan")
            } else if s.isActive {
                Text("\(Image(systemName: "figure.hiking")) \(Format.km(s.walkedMeters)) km")
            } else if let m = s.lastHikeMeters {
                Text("\(Image(systemName: "figure.hiking")) Laatst \(Format.km(m)) km")
            } else {
                Text("\(Image(systemName: "figure.hiking")) Wandelvrij")
            }
        }
    }

    private var corner: some View {
        Image(systemName: "figure.hiking")
            .font(.title2)
            .widgetLabel {
                if s.isActive, let p = s.progress {
                    Gauge(value: p) { Text("") }.tint(.orange)
                } else {
                    Text(s.isActive ? "\(Format.km(s.walkedMeters)) km" : "Wandelen")
                }
            }
    }

    private var rectangular: some View {
        VStack(alignment: .leading, spacing: 2) {
            if s.isActive {
                Label(s.routeName ?? "Vrije wandeling", systemImage: "figure.hiking")
                    .font(.headline).lineLimit(1).widgetAccentable()
                if let rem = s.remainingMeters {
                    Text("\(Format.km(rem)) km te gaan").font(.body.monospacedDigit())
                    ProgressView(value: s.progress ?? 0).tint(s.offRoute ? .yellow : .orange)
                } else {
                    Text("\(Format.km(s.walkedMeters)) km gewandeld").font(.body.monospacedDigit())
                }
                if s.offRoute { Text("Naast de route!").font(.caption2).foregroundStyle(.yellow) }
            } else if let name = s.lastHikeName, let m = s.lastHikeMeters {
                Label("Laatste wandeling", systemImage: "figure.hiking").font(.caption2).widgetAccentable()
                Text(name).font(.headline).lineLimit(1)
                Text("\(Format.km(m)) km").font(.body.monospacedDigit())
            } else {
                Label("Wandelvrij", systemImage: "figure.hiking").font(.headline).widgetAccentable()
                Text("Tik om een route te starten").font(.caption2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

@main
struct WandelvrijWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "WandelvrijWidget", provider: Provider()) { entry in
            WidgetView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Wandelvrij")
        .description("Resterende afstand van je wandeling, of je laatste wandeling.")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline, .accessoryCorner])
    }
}
