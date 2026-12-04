import SwiftUI
import HeatKit

extension IntelligenceLayer {
    var tint: Color {
        switch self {
        case .events: return .heatAccent
        case .tickets: return Color(red: 0.34, green: 0.90, blue: 0.70)
        case .listeners: return Color(red: 0.34, green: 0.73, blue: 1.0)
        case .momentum: return Color(red: 0.77, green: 0.58, blue: 1.0)
        case .opportunity: return Color(red: 1.0, green: 0.76, blue: 0.32)
        case .presence: return Color(red: 0.96, green: 0.49, blue: 0.72)
        }
    }
    var symbol: String {
        switch self {
        case .events: return "calendar"
        case .tickets: return "ticket"
        case .listeners: return "headphones"
        case .momentum: return "chart.line.uptrend.xyaxis"
        case .opportunity: return "point.topleft.down.curvedto.point.bottomright.up"
        case .presence: return "person.2.wave.2"
        }
    }
}

struct IntelligenceLayersSheet: View {
    @EnvironmentObject private var intelligence: IntelligenceStore
    @EnvironmentObject private var env: AppEnvironment
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Choose the signal behind the map. Each layer keeps its own units, time period and evidence.")
                        .font(.subheadline).foregroundStyle(.secondary)
                    ForEach(IntelligenceLayer.allCases) { layer in
                        Button {
                            intelligence.select(layer)
                        } label: {
                            HStack(spacing: 14) {
                                Image(systemName: layer.symbol)
                                    .foregroundStyle(layer.tint)
                                    .frame(width: 28)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(layer.label).font(.body.weight(.semibold)).foregroundStyle(.primary)
                                    Text(layer.detail).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer(minLength: 2)
                                if intelligence.layer == layer {
                                    Image(systemName: "checkmark.circle.fill").foregroundStyle(layer.tint)
                                } else if layer.requiresWorkspace {
                                    Image(systemName: "lock").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            .padding(.vertical, 5)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(intelligence.layer == layer ? .isSelected : [])
                    }
                } header: { Text("Map layers") }

                if intelligence.layer.requiresWorkspace {
                    Section("Period") {
                        Picker("Period", selection: Binding(get: { intelligence.period }, set: { intelligence.setPeriod($0) })) {
                            ForEach(IntelligencePeriod.allCases, id: \.self) { period in
                                Text(period.label).tag(period)
                            }
                        }
                        .pickerStyle(.segmented)
                    }
                    connectionSection
                }

                if let dataset = intelligence.dataset {
                    Section("Markets · \(dataset.summary.visibleMarkets)") {
                        if dataset.points.isEmpty {
                            Text("No publishable data for this layer and period.").foregroundStyle(.secondary)
                        }
                        ForEach(dataset.points) { point in
                            Button {
                                env.camera.flyTo(Coordinate(lat: point.lat, lng: point.lng))
                                dismiss()
                            } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack {
                                        Text(point.label).fontWeight(.semibold)
                                        Spacer()
                                        if let value = point.value {
                                            Text(value.formatted(.number.precision(.fractionLength(0...1))))
                                                .monospacedDigit()
                                        } else { Text("Unavailable").font(.caption) }
                                    }
                                    Text("\(point.unit) · \(point.confidence) evidence · \(point.freshness)")
                                        .font(.caption).foregroundStyle(.secondary)
                                    if let reason = point.reasons.first {
                                        Text(reason).font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    Section("Sources & freshness") {
                        ForEach(dataset.sources) { source in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(source.label).font(.subheadline.weight(.medium))
                                Text(source.status.capitalized).font(.caption).foregroundStyle(.secondary)
                                if let updated = source.lastUpdatedAt {
                                    Text(updated, style: .relative).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        ForEach(Array(dataset.notices.enumerated()), id: \.offset) { _, notice in
                            Text(notice).font(.caption).foregroundStyle(.secondary)
                        }
                        Text("Updated \(dataset.generatedAt.formatted(date: .abbreviated, time: .shortened))")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }

                Section {
                    Text("Audience and area activity use aggregates. Small samples stay hidden. Map intensity is a relative signal, not a count of people at a location.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("HEAT layers")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("View map") { dismiss() } } }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder private var connectionSection: some View {
        Section {
            switch intelligence.phase {
            case .connectionRequired:
                Label("Connect your Flow or Tourify workspace to view private audience and ticket data.", systemImage: "lock.shield")
                    .font(.subheadline)
            case .awaitingViewport:
                Text("Move the map to choose an area.").font(.subheadline)
            case .loading:
                HStack { ProgressView(); Text("Loading \(intelligence.layer.label.lowercased())…") }
                    .font(.subheadline)
            case .failed(let message):
                Text(message).font(.subheadline)
                Button("Try again") { intelligence.reload() }
            case .loaded:
                if intelligence.dataset?.points.isEmpty == true {
                    Text("This workspace has no publishable signal here yet. Connect a data source or choose another area.")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
            case .consumerEvents:
                EmptyView()
            }
        } header: { Text("Workspace access") }
    }
}

struct IntelligenceMapStatus: View {
    @EnvironmentObject private var intelligence: IntelligenceStore
    let openLayers: () -> Void

    var body: some View {
        Button(action: openLayers) {
            HStack(spacing: 10) {
                Image(systemName: intelligence.layer.symbol).foregroundStyle(intelligence.layer.tint)
                VStack(alignment: .leading, spacing: 3) {
                    Text("\(intelligence.layer.label) · \(intelligence.period.label)")
                        .font(.subheadline.weight(.semibold))
                    Text(status).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: "chevron.up").font(.caption.weight(.bold))
            }
            .padding(14)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
    }

    private var status: String {
        switch intelligence.phase {
        case .connectionRequired: return "Workspace connection required"
        case .awaitingViewport: return "Choose an area on the map"
        case .loading: return "Updating this area…"
        case .failed: return "Layer unavailable · tap to retry"
        case .loaded:
            let count = intelligence.dataset?.summary.visibleMarkets ?? 0
            return count == 0 ? "No publishable data in this area" : "\(count) markets · tap for evidence and sources"
        case .consumerEvents: return "Public events"
        }
    }
}
