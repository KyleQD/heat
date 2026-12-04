import SwiftUI
import HeatKit

extension IntelligenceLayer {
    var tint: Color {
        let hex = UInt32(colorHex.dropFirst(), radix: 16) ?? 0xff873f
        return Color(red: Double((hex >> 16) & 255) / 255, green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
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
    @EnvironmentObject private var connection: FlowConnection
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if intelligence.layer.requiresWorkspace, let point = intelligence.selectedPoint, let dataset = intelligence.dataset {
                    IntelligenceEvidenceSection(point: point, dataset: dataset, plan: intelligence.plan) {
                        env.camera.flyTo(Coordinate(lat: point.lat, lng: point.lng)); dismiss()
                    }
                    Button("Close market evidence") { intelligence.selectPoint(nil) }
                }
                layersSection
                if intelligence.layer.requiresWorkspace {
                    workspaceSection
                    Section("Period") {
                        Picker("Period", selection: Binding(get: { intelligence.period }, set: { intelligence.setPeriod($0) })) {
                            ForEach(IntelligencePeriod.allCases, id: \.self) { Text($0.label).tag($0) }
                        }.pickerStyle(.segmented)
                    }
                    requestSection
                    if let dataset = intelligence.dataset { marketsSection(dataset); sourcesSection(dataset) }
                    IntelligencePlanSection(plan: intelligence.plan) { stop in
                        env.camera.flyTo(stop.coordinate); dismiss()
                    }
                }
                Section {
                    Text("Audience and area activity use approved aggregates. Small samples stay hidden. Map intensity is a relative signal; a measured zero remains selectable without a hotspot.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("HEAT layers")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("View map") { dismiss() } }
                if intelligence.layer.requiresWorkspace && intelligence.workspaceId != nil {
                    ToolbarItem(placement: .navigationBarLeading) {
                        NavigationLink("Plan") {
                            List { IntelligencePlanSection(plan: intelligence.plan) { stop in env.camera.flyTo(stop.coordinate); dismiss() } }
                                .navigationTitle("Market plan")
                        }
                    }
                }
            }
            .task { if env.api.currentToken != nil { await intelligence.loadWorkspaces() } }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    private var layersSection: some View {
        Section("Map layers") {
            Text("Choose the signal behind the map. Each layer keeps its own units, period and evidence.")
                .font(.subheadline).foregroundStyle(.secondary)
            ForEach(IntelligenceLayer.allCases) { layer in
                Button { intelligence.select(layer) } label: {
                    HStack(spacing: 14) {
                        Image(systemName: layer.symbol).foregroundStyle(layer.tint).frame(width: 28)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(layer.label).font(.body.weight(.semibold)).foregroundStyle(.primary)
                            Text(layer.detail).font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 2)
                        if intelligence.layer == layer { Image(systemName: "checkmark.circle.fill").foregroundStyle(layer.tint) }
                        else if layer.requiresWorkspace && intelligence.workspaceId == nil { Image(systemName: "lock").font(.caption).foregroundStyle(.secondary) }
                    }.padding(.vertical, 5)
                }.buttonStyle(.plain).accessibilityAddTraits(intelligence.layer == layer ? .isSelected : [])
            }
        }
    }

    private var workspaceSection: some View {
        Section("Workspace access") {
            if intelligence.isLoadingWorkspaces || connection.isConnecting {
                HStack { ProgressView(); Text(connection.isConnecting ? "Connecting with Flow…" : "Checking workspace access…") }
            }
            if !intelligence.workspaces.isEmpty {
                Picker("Workspace", selection: Binding(get: { intelligence.workspaceId?.uuidString ?? "" }, set: { value in
                    let workspace = intelligence.workspaces.first { $0.id.uuidString == value }
                    intelligence.configureWorkspace(id: workspace?.id, subjectType: workspace?.subjects.first?.subjectType ?? .artist)
                })) {
                    Text("Choose a workspace").tag("")
                    ForEach(intelligence.workspaces) { Text($0.name).tag($0.id.uuidString) }
                }
                if let workspace = intelligence.workspace {
                    Picker("Report scope", selection: Binding(get: { intelligence.subjectType ?? .artist }, set: {
                        intelligence.configureWorkspace(id: workspace.id, subjectType: $0)
                    })) {
                        ForEach(IntelligenceSubjectType.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) }
                    }
                    Picker("Subject", selection: Binding(get: { intelligence.subjectId ?? "" }, set: {
                        intelligence.configureWorkspace(id: workspace.id, subjectId: $0.isEmpty ? nil : $0, subjectType: intelligence.subjectType)
                    })) {
                        Text("All authorized \(intelligence.subjectType?.rawValue ?? "artist")s").tag("")
                        ForEach(workspace.subjects.filter { $0.subjectType == intelligence.subjectType }) { Text($0.label).tag($0.subjectId) }
                    }
                    Text("Access is checked for your own Flow identity on every private request.").font(.caption).foregroundStyle(.secondary)
                }
                Button("Refresh workspace access") { Task { await intelligence.loadWorkspaces() } }
                Button("Disconnect this device", role: .destructive) { Task { await connection.disconnect() } }
            } else {
                Text("Use your existing Flow account to connect a workspace. Public events are available without a workspace.")
                    .font(.subheadline)
                Button("Connect with Flow") { connection.connect() }
                    .disabled(connection.isConnecting || connection.loginURL == nil)
                if connection.loginURL == nil {
                    Text("Private sign-in has not been enabled in this build. Ask your workspace owner to configure the trusted Flow connection.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            if let error = intelligence.connectionError { Text(error).font(.caption).foregroundStyle(.secondary) }
            if let message = connection.message { Text(message).font(.caption).foregroundStyle(.secondary) }
        }
    }

    @ViewBuilder private var requestSection: some View {
        Section {
            switch intelligence.phase {
            case .connectionRequired:
                Label(intelligence.lastError?.recoveryMessage ?? "Choose a connected workspace and report scope.", systemImage: "lock.shield")
                if intelligence.lastError?.recoveryAction == .signIn { Button("Sign in again") { connection.connect() } }
            case .awaitingViewport: Text("Move the map to choose an area.")
            case .loading: HStack { ProgressView(); Text("Loading \(intelligence.layer.label.lowercased())…") }
            case .failed(let message):
                Text(message)
                if intelligence.lastError?.recoveryAction == .narrowQuery {
                    Button("Return to map and zoom in") { dismiss() }
                } else { Button("Try again") { intelligence.reload() } }
            case .loaded:
                if let dataset = intelligence.dataset, dataset.points.isEmpty {
                    Text(dataset.coverage?.sourceConnected == false ? "No connected source covers this layer yet." : "No publishable observations match this area and period.")
                }
            case .consumerEvents: EmptyView()
            }
        }.font(.subheadline)
    }

    private func marketsSection(_ dataset: IntelligenceDataset) -> some View {
        Section("Markets · \(dataset.summary.visibleMarkets)") {
            if let measurement = dataset.measurement {
                Text("\(measurement.periodStart.formatted(date: .abbreviated, time: .shortened)) – \(measurement.periodEnd.formatted(date: .abbreviated, time: .shortened))")
                    .font(.caption).foregroundStyle(.secondary)
            }
            ForEach(dataset.points) { point in
                Button { intelligence.selectPoint(point.id) } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(point.label).fontWeight(.semibold)
                            Text("\(point.unit) · \(point.confidence) evidence · \(point.freshness)")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Text(point.value.map { $0.formatted(.number.precision(.fractionLength(0...1))) } ?? "Unavailable").monospacedDigit()
                        Image(systemName: intelligence.selectedPointId == point.id ? "checkmark.circle.fill" : "info.circle")
                    }
                }.buttonStyle(.plain).accessibilityHint("Select to read evidence and save this market to your plan")
            }
            if let coverage = dataset.coverage {
                ForEach(coverage.geographies.filter { $0.status != "measured" && $0.status != "measured_zero" }) { area in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(area.geographyId.replacingOccurrences(of: "-", with: " ").capitalized)
                        Text("\(area.status.replacingOccurrences(of: "_", with: " ")) · \(area.reason)").font(.caption).foregroundStyle(.secondary)
                    }
                }
                if coverage.truncated == true { Text("This view is truncated. Narrow the area to see all matching evidence.").font(.caption) }
            }
        }
    }

    private func sourcesSection(_ dataset: IntelligenceDataset) -> some View {
        Section("Sources & freshness") {
            ForEach(dataset.sources) { source in
                VStack(alignment: .leading, spacing: 5) {
                    Text(source.label).font(.subheadline.weight(.medium))
                    Text("Connection: \((source.connectionStatus ?? source.status).replacingOccurrences(of: "_", with: " "))")
                    Text("Evidence: \(source.evidenceFreshness ?? "unavailable")")
                    if let date = source.lastSuccessfulSyncAt { Text("Last successful sync: \(date.formatted(date: .abbreviated, time: .shortened))") }
                    if let date = source.selectedEvidenceAt ?? source.lastUpdatedAt { Text("Selected observation: \(date.formatted(date: .abbreviated, time: .shortened))") }
                    if let attribution = source.attribution { Text(attribution) }
                }.font(.caption).foregroundStyle(.secondary)
            }
            ForEach(Array(dataset.notices.enumerated()), id: \.offset) { _, notice in Text(notice).font(.caption).foregroundStyle(.secondary) }
            Text("Calculated \(dataset.generatedAt.formatted(date: .abbreviated, time: .shortened)) · \(dataset.modelVersion)").font(.caption).foregroundStyle(.secondary)
        }
    }
}

private struct IntelligenceEvidenceSection: View {
    let point: IntelligencePoint
    let dataset: IntelligenceDataset
    @ObservedObject var plan: IntelligencePlanStore
    let viewOnMap: () -> Void
    var body: some View {
        Section("Evidence · \(point.label)") {
            LabeledContent("Value", value: "\(point.value.map { $0.formatted(.number.precision(.fractionLength(0...1))) } ?? "Unavailable") \(point.unit)")
            LabeledContent("Relative score", value: point.score.map { "\($0.formatted(.number.precision(.fractionLength(0...1)))) / 100" } ?? "Unavailable")
            LabeledContent("Confidence", value: point.confidence.capitalized)
            LabeledContent("Freshness", value: point.freshness.capitalized)
            if let trend = point.trendPct { LabeledContent("Change vs prior period", value: "\(trend.formatted(.number.precision(.fractionLength(0...1))))%") }
            if let size = point.sampleSize { LabeledContent("Qualified sample", value: String(size)) }
            if let start = point.periodStart, let end = point.periodEnd {
                Text("Evidence window: \(start.formatted(date: .abbreviated, time: .shortened)) – \(end.formatted(date: .abbreviated, time: .shortened))")
            }
            if let definition = point.metricDefinition { Text("Definition: \(definition)").font(.caption) }
            ForEach(point.metrics.keys.sorted(), id: \.self) { key in
                LabeledContent(key.replacingOccurrences(of: "_", with: " ").capitalized,
                    value: (point.metrics[key] ?? nil).map { $0.formatted(.number.precision(.fractionLength(0...1))) } ?? "Unavailable")
            }
            ForEach(Array(point.reasons.enumerated()), id: \.offset) { _, reason in Text(reason).font(.subheadline) }
            if let comparison = point.comparison {
                Label(comparison.eligible ? "Eligible for comparable-market analysis" : "Comparison unavailable", systemImage: comparison.eligible ? "checkmark.circle" : "info.circle")
                ForEach(Array(comparison.reasons.enumerated()), id: \.offset) { _, reason in Text(reason).font(.caption) }
                if !comparison.components.isEmpty { Text("Comparable inputs: \(comparison.components.joined(separator: ", "))").font(.caption) }
            }
            Text("Sources: \(dataset.sources.filter { point.sourceIds.contains($0.id) }.map(\.label).joined(separator: ", "))").font(.caption)
            if let evidence = point.provenance {
                if let date = evidence.sourceObservedAt { Text("Observed: \(date.formatted(date: .abbreviated, time: .shortened))").font(.caption) }
                if let date = evidence.sourceSyncedAt { Text("Synced: \(date.formatted(date: .abbreviated, time: .shortened))").font(.caption) }
                Text("Score calculated: \(evidence.scoreCalculatedAt.formatted(date: .abbreviated, time: .shortened)) · \(evidence.scoreModelVersion)").font(.caption)
                ForEach(evidence.metricDefinitions, id: \.self) { Text($0).font(.caption).textSelection(.enabled) }
            }
            Button("View this market on map", action: viewOnMap)
            Button(plan.stops.contains { $0.id == point.id } ? "Saved to market plan" : "Add to market plan") { plan.add(point) }
                .disabled(plan.stops.contains { $0.id == point.id })
            if let message = plan.message { Text(message).font(.caption).foregroundStyle(.secondary) }
        }
    }
}

private struct IntelligencePlanSection: View {
    @ObservedObject var plan: IntelligencePlanStore
    let showStop: (IntelligencePlanStop) -> Void
    var body: some View {
        Section("Market plan · \(plan.stops.count) of 8") {
            Text("Saved markets remain in this plan when you change layers, periods or the visible area. This is an ordered shortlist; it does not estimate travel or guarantee a booking.").font(.caption).foregroundStyle(.secondary)
            ForEach(plan.stops) { stop in
                HStack {
                    Button(stop.label) { showStop(stop) }
                    Spacer()
                    if let index = plan.stops.firstIndex(where: { $0.id == stop.id }), index > 0 {
                        Button { plan.move(fromOffsets: IndexSet(integer: index), toOffset: index - 1) } label: { Image(systemName: "arrow.up") }
                            .accessibilityLabel("Move \(stop.label) earlier")
                    }
                    Button(role: .destructive) { plan.remove(id: stop.id) } label: { Image(systemName: "minus.circle") }
                        .accessibilityLabel("Remove \(stop.label)")
                }.buttonStyle(.borderless)
            }
            if !plan.stops.isEmpty, let json = plan.exportJSON() {
                ShareLink(item: json, subject: Text("HEAT market plan"), message: Text("Market shortlist with coordinates. Private analytics and session credentials are excluded.")) { Label("Export market plan", systemImage: "square.and.arrow.up") }
            }
        }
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
                    Text("\(intelligence.layer.label) · \(intelligence.period.label)").font(.subheadline.weight(.semibold))
                    Text(status).font(.caption).foregroundStyle(.secondary)
                }
                Spacer(); Image(systemName: "chevron.up").font(.caption.weight(.bold))
            }.padding(14).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
        }.buttonStyle(.plain).padding(.horizontal, 16)
    }
    private var status: String {
        switch intelligence.phase {
        case .connectionRequired: return "Workspace connection required"
        case .awaitingViewport: return "Choose an area on the map"
        case .loading: return "Updating this area…"
        case .failed: return intelligence.lastError?.recoveryAction == .narrowQuery ? "Zoom in to a smaller area" : "Layer unavailable · tap for recovery"
        case .loaded:
            let count = intelligence.dataset?.summary.visibleMarkets ?? 0
            return count == 0 ? "No publishable data in this area" : "\(count) markets · tap a marker for evidence"
        case .consumerEvents: return "Public events"
        }
    }
}
