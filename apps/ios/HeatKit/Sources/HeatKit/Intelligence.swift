import Foundation
import Combine

/// Wire vocabulary shared with @heat/intelligence. Personal locations never
/// appear in this contract; points are public venues or approved aggregates.
public enum IntelligenceLayer: String, Codable, CaseIterable, Sendable, Identifiable {
    case events, tickets, listeners, momentum, opportunity, presence
    public var id: String { rawValue }
    public var requiresWorkspace: Bool { self != .events }
    public var label: String {
        switch self {
        case .events: return "Upcoming events"
        case .tickets: return "Ticket demand"
        case .listeners: return "Audience"
        case .momentum: return "Momentum"
        case .opportunity: return "Tour opportunity"
        case .presence: return "Area activity"
        }
    }
    /// Mirrors the shared registry; brand themes do not change a layer's meaning.
    public var colorHex: String {
        switch self {
        case .events: return "#ff873f"
        case .tickets: return "#ff604f"
        case .listeners: return "#a78bfa"
        case .momentum: return "#f472b6"
        case .opportunity: return "#e7bd63"
        case .presence: return "#46c9d1"
        }
    }
    public var detail: String {
        switch self {
        case .events: return "Discover public events and venues near you."
        case .tickets: return "Compare reported ticket demand across markets."
        case .listeners: return "Find the cities where your audience listens."
        case .momentum: return "See how demand is changing against the previous period."
        case .opportunity: return "Compare audience and ticket signals for tour planning."
        case .presence: return "Explore consented area activity in coarse aggregates."
        }
    }
}

public enum IntelligencePeriod: String, Codable, CaseIterable, Sendable {
    case day = "24h", week = "7d", month = "30d"
    public var label: String {
        switch self {
        case .day: return "24 hours"
        case .week: return "7 days"
        case .month: return "30 days"
        }
    }
}

public enum IntelligenceSubjectType: String, Codable, CaseIterable, Sendable {
    case artist, event, venue, market
}

public struct IntelligencePoint: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let label: String
    public let lat: Double
    public let lng: Double
    public let value: Double?
    public let score: Double?
    public let unit: String
    public let confidence: String
    public let freshness: String
    public let observedAt: Date
    public let periodStart: Date?
    public let periodEnd: Date?
    public let sampleSize: Int?
    public let trendPct: Double?
    public let reasons: [String]
    public let metrics: [String: Double?]
    public let sourceIds: [String]
    public let metricDefinition: String?
    public let event: IntelligenceEventEvidence?
    public let comparison: IntelligenceComparisonEvidence?
    public let provenance: IntelligenceProvenance?
}

public struct IntelligenceEventEvidence: Codable, Equatable, Sendable {
    public let id: String
    public let startsAt: Date?, endsAt: Date?
    public let localDate: String?, timePrecision: String, timezone: String, status: String
    public let venueId: String?, venueName: String?, venueAddress: String?
    public let ticketUrl: String?, detailUrl: String?
}
public struct IntelligenceComparisonEvidence: Codable, Equatable, Sendable {
    public let eligible: Bool
    public let key: String?
    public let reasons: [String], components: [String]
}
public struct IntelligenceProvenance: Codable, Equatable, Sendable {
    public let sourceObservedAt: Date?, sourceSyncedAt: Date?
    public let scoreCalculatedAt: Date
    public let scoreModelVersion: String
    public let observationIds: [String], metricDefinitions: [String]
}
public struct IntelligenceMeasurement: Decodable, Sendable {
    public let kind: String, timeDirection: String
    public let periodStart: Date, periodEnd: Date
    public let unit: String, scoreModelVersion: String
}
public struct IntelligenceCoverage: Decodable, Sendable {
    public struct Geography: Decodable, Sendable, Identifiable {
        public var id: String { geographyId }
        public let geographyId: String, status: String, reason: String
    }
    public let registryVersion: String
    public let geographies: [Geography]
    public let sourceConnected: Bool
    public let truncated: Bool?
}

public struct IntelligenceSource: Decodable, Sendable, Identifiable {
    public let id: String
    public let label: String
    public let kind: String
    public let status: String
    public let metrics: [String]
    public let lastUpdatedAt: Date?
    public let attribution: String?
    public let connectionStatus: String?
    public let evidenceFreshness: String?
    public let lastAttemptAt: Date?
    public let lastSuccessfulSyncAt: Date?
    public let selectedEvidenceAt: Date?
}

public struct IntelligenceSummary: Decodable, Sendable {
    public let visibleMarkets: Int
    public let totalValue: Double?
    public let unit: String
    public let strongestMarket: String?
    public let lastObservedAt: Date?
    public let suppressedCount: Int
}

public struct IntelligenceDataset: Decodable, Sendable {
    public let mode: String
    public let generatedAt: Date
    public let layer: IntelligenceLayer
    public let period: IntelligencePeriod
    public let points: [IntelligencePoint]
    public let sources: [IntelligenceSource]
    public let notices: [String]
    public let summary: IntelligenceSummary
    public let modelVersion: String
    public let measurement: IntelligenceMeasurement?
    public let coverage: IntelligenceCoverage?

    /// Suppressed / unavailable scores never produce a visible hotspot.
    public var heatPoints: [HeatPoint] {
        points.compactMap { point in
            guard let score = point.score, score.isFinite, score > 0,
                  point.lat.isFinite, point.lng.isFinite,
                  (-90...90).contains(point.lat), (-180...180).contains(point.lng),
                  point.confidence != "unavailable" else { return nil }
            return HeatPoint(lat: point.lat, lng: point.lng, weight: min(1, max(0, score / 100)))
        }
    }
}

public struct IntelligenceViewport: Equatable, Sendable {
    public let west: Double, south: Double, east: Double, north: Double
    public let zoom: Double

    public init?(west: Double, south: Double, east: Double, north: Double, zoom: Double) {
        guard [west, south, east, north].allSatisfy(\.isFinite),
              west >= -180, east <= 180, south >= -85, north <= 85,
              west < east, south < north, east - west <= 100, north - south <= 65,
              zoom.isFinite, (0...22).contains(zoom) else { return nil }
        self.west = west; self.south = south; self.east = east; self.north = north; self.zoom = zoom
    }
    public var bbox: String { "\(west),\(south),\(east),\(north)" }
}

public struct IntelligenceWorkspace: Decodable, Sendable, Identifiable {
    public struct Subject: Decodable, Sendable, Identifiable {
        public var id: String { "\(subjectType.rawValue):\(subjectId)" }
        public let subjectType: IntelligenceSubjectType
        public let subjectId: String, label: String
    }
    public let id: UUID
    public let name: String, role: String
    public let subjects: [Subject]
}
public struct IntelligenceWorkspaceResponse: Decodable, Sendable {
    public let userId: String
    public let workspaces: [IntelligenceWorkspace]
}

/// The host supplies a workspace only after its account-linking flow resolves
/// it. A workspace identifier is never authorization: the API verifies active
/// membership using the Keychain session for every private request.
@MainActor
public final class IntelligenceStore: ObservableObject {
    public enum Phase: Equatable {
        case consumerEvents, connectionRequired, awaitingViewport, loading, loaded
        case failed(String)
    }
    @Published public private(set) var layer: IntelligenceLayer = .events
    @Published public private(set) var period: IntelligencePeriod = .week
    @Published public private(set) var phase: Phase = .consumerEvents
    @Published public private(set) var dataset: IntelligenceDataset?
    @Published public private(set) var workspaceId: UUID?
    @Published public private(set) var workspaces: [IntelligenceWorkspace] = []
    @Published public private(set) var verifiedUserId: String?
    @Published public private(set) var isLoadingWorkspaces = false
    @Published public private(set) var connectionError: String?
    @Published public private(set) var lastError: HEATError?
    @Published public private(set) var selectedPointId: String?
    public let plan: IntelligencePlanStore
    public private(set) var subjectId: String?
    public private(set) var subjectType: IntelligenceSubjectType?
    private var viewport: IntelligenceViewport?
    private let api: APIClient
    private var task: Task<Void, Never>?
    private var generation = 0
    private var workspaceGeneration = 0

    public init(api: APIClient, plan: IntelligencePlanStore? = nil) { self.api = api; self.plan = plan ?? IntelligencePlanStore() }

    public var selectedPoint: IntelligencePoint? { dataset?.points.first { $0.id == selectedPointId } }
    public var workspace: IntelligenceWorkspace? { workspaces.first { $0.id == workspaceId } }
    public func selectPoint(_ id: String?) { selectedPointId = id.flatMap { candidate in dataset?.points.contains { $0.id == candidate } == true ? candidate : nil } }

    public func loadWorkspaces() async {
        workspaceGeneration += 1; let requestGeneration = workspaceGeneration
        guard let token = api.currentToken else { connectionError = "Sign in with Flow to choose a workspace."; return }
        isLoadingWorkspaces = true; connectionError = nil
        defer { if workspaceGeneration == requestGeneration { isLoadingWorkspaces = false } }
        do {
            let result = try await api.get(IntelligenceWorkspaceResponse.self, path: "/v1/intelligence/workspaces", authenticated: true)
            guard workspaceGeneration == requestGeneration, api.currentToken == token else { return }
            let previousUser = verifiedUserId
            verifiedUserId = result.userId; workspaces = result.workspaces
            if previousUser != nil && previousUser != result.userId { configureWorkspace(id: nil) }
            if let workspaceId, !workspaces.contains(where: { $0.id == workspaceId }) { configureWorkspace(id: nil) }
            if self.workspaceId == nil, workspaces.count == 1, let only = workspaces.first {
                configureWorkspace(id: only.id, subjectType: only.subjects.first?.subjectType ?? .artist)
            } else { plan.configure(userId: verifiedUserId, workspaceId: workspaceId, subjectType: subjectType, subjectId: subjectId) }
            if result.workspaces.isEmpty { connectionError = "Your Flow account has no connected HEAT workspace yet. Ask your workspace owner to enable HEAT." }
        } catch {
            guard workspaceGeneration == requestGeneration else { return }
            if let error = error as? HEATError { connectionError = error.recoveryMessage; lastError = error }
            else { connectionError = "Could not load your workspaces. Check your connection." }
            workspaces = []; verifiedUserId = nil; configureWorkspace(id: nil)
        }
    }

    public func disconnect() {
        workspaceGeneration += 1; isLoadingWorkspaces = false
        api.clearSession(); workspaces = []; verifiedUserId = nil; connectionError = nil
        configureWorkspace(id: nil)
    }

    public func configureWorkspace(id: UUID?, subjectId: String? = nil, subjectType: IntelligenceSubjectType? = nil) {
        self.workspaceId = id
        self.subjectId = subjectId
        self.subjectType = subjectType
        selectedPointId = nil
        plan.configure(userId: verifiedUserId, workspaceId: id, subjectType: subjectType, subjectId: subjectId)
        reload()
    }

    public func select(_ layer: IntelligenceLayer) { self.layer = layer; reload() }
    public func setPeriod(_ period: IntelligencePeriod) { self.period = period; reload() }
    public func viewportChanged(_ viewport: IntelligenceViewport) {
        guard self.viewport != viewport else { return }
        self.viewport = viewport
        reload()
    }
    public func viewportUnavailable() {
        viewport = nil
        guard layer.requiresWorkspace else { return }
        generation += 1; task?.cancel(); dataset = nil
        lastError = HEATError(code: .queryTooBroad, message: "Unsupported map area")
        phase = .failed(lastError!.recoveryMessage)
    }

    /// Clears private results synchronously before any new request, including
    /// workspace changes, logout and a switch back to the public event map.
    public func reload() {
        generation += 1
        let currentGeneration = generation
        task?.cancel()
        dataset = nil
        lastError = nil
        guard layer != .events else { phase = .consumerEvents; return }
        guard let workspaceId, subjectType != nil, api.currentToken != nil else { phase = .connectionRequired; return }
        guard let viewport else { phase = .awaitingViewport; return }
        phase = .loading
        let selectedLayer = layer, selectedPeriod = period, selectedSubject = subjectId, selectedSubjectType = subjectType
        task = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: 250_000_000)
                guard let self, !Task.isCancelled else { return }
                let result = try await self.api.intelligenceMap(layer: selectedLayer, period: selectedPeriod,
                    viewport: viewport, workspaceId: workspaceId, subjectId: selectedSubject, subjectType: selectedSubjectType)
                guard !Task.isCancelled, self.generation == currentGeneration else { return }
                // A live request may never silently fall back to demo results.
                guard result.mode == "live", result.layer == selectedLayer, result.period == selectedPeriod else {
                    self.phase = .failed("The server returned a different map. Try again."); return
                }
                self.dataset = result
                if let selectedPointId = self.selectedPointId, !result.points.contains(where: { $0.id == selectedPointId }) { self.selectedPointId = nil }
                self.phase = .loaded
            } catch is CancellationError {
                return
            } catch let error as HEATError {
                guard let self, !Task.isCancelled, self.generation == currentGeneration else { return }
                self.lastError = error
                if error.code == .authRequired || error.code == .forbidden || error.code == .workspaceAccessDenied || error.code == .connectionRequired { self.phase = .connectionRequired }
                else if error.code == .intelligenceDisabled || error.code == .intelligenceNotReady {
                    self.phase = .failed("Private data sources are not connected to HEAT yet.")
                }
                else { self.phase = .failed(error.recoveryMessage) }
            } catch {
                guard let self, !Task.isCancelled, self.generation == currentGeneration else { return }
                self.phase = .failed("Couldn't load this layer. Check your connection.")
            }
        }
    }
}
