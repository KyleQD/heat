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
        case .events: return "Events"
        case .tickets: return "Ticket demand"
        case .listeners: return "Listeners"
        case .momentum: return "Momentum"
        case .opportunity: return "Tour opportunity"
        case .presence: return "Area activity"
        }
    }
    public var detail: String {
        switch self {
        case .events: return "Discover public events and venues near you."
        case .tickets: return "Compare completed ticket sales across markets."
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

public enum IntelligenceSubjectType: String, Codable, Sendable {
    case artist, event, venue, market
}

public struct IntelligencePoint: Decodable, Sendable, Identifiable {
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
    public let sampleSize: Int?
    public let trendPct: Double?
    public let reasons: [String]
    public let metrics: [String: Double?]
    public let sourceIds: [String]
}

public struct IntelligenceSource: Decodable, Sendable, Identifiable {
    public let id: String
    public let label: String
    public let kind: String
    public let status: String
    public let metrics: [String]
    public let lastUpdatedAt: Date?
    public let attribution: String?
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
    public let zoom: Int

    public init?(west: Double, south: Double, east: Double, north: Double, zoom: Int) {
        guard [west, south, east, north].allSatisfy(\.isFinite),
              west >= -180, east <= 180, south >= -90, north <= 90,
              west < east, south < north, (0...20).contains(zoom) else { return nil }
        self.west = west; self.south = south; self.east = east; self.north = north; self.zoom = zoom
    }
    public var bbox: String { "\(west),\(south),\(east),\(north)" }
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
    public private(set) var subjectId: String?
    public private(set) var subjectType: IntelligenceSubjectType?
    private var viewport: IntelligenceViewport?
    private let api: APIClient
    private var task: Task<Void, Never>?
    private var generation = 0

    public init(api: APIClient) { self.api = api }

    public func configureWorkspace(id: UUID?, subjectId: String? = nil, subjectType: IntelligenceSubjectType? = nil) {
        self.workspaceId = id
        self.subjectId = subjectId
        self.subjectType = subjectType
        reload()
    }

    public func select(_ layer: IntelligenceLayer) { self.layer = layer; reload() }
    public func setPeriod(_ period: IntelligencePeriod) { self.period = period; reload() }
    public func viewportChanged(_ viewport: IntelligenceViewport) {
        guard self.viewport != viewport else { return }
        self.viewport = viewport
        reload()
    }

    /// Clears private results synchronously before any new request, including
    /// workspace changes, logout and a switch back to the public event map.
    public func reload() {
        generation += 1
        let currentGeneration = generation
        task?.cancel()
        dataset = nil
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
                self.phase = .loaded
            } catch is CancellationError {
                return
            } catch let error as HEATError {
                guard let self, !Task.isCancelled, self.generation == currentGeneration else { return }
                if error.code == .authRequired || error.code == .forbidden || error.code == .workspaceAccessDenied { self.phase = .connectionRequired }
                else if error.code == .intelligenceDisabled || error.code == .intelligenceNotReady {
                    self.phase = .failed("Private data sources are not connected to HEAT yet.")
                }
                else { self.phase = .failed("This layer is unavailable. Try again.") }
            } catch {
                guard let self, !Task.isCancelled, self.generation == currentGeneration else { return }
                self.phase = .failed("Couldn't load this layer. Check your connection.")
            }
        }
    }
}
