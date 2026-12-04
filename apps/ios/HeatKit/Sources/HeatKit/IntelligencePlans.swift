import Foundation
import Combine
import CryptoKit

public struct IntelligencePlanStop: Codable, Equatable, Identifiable, Sendable {
    public let id: String, label: String
    public let coordinate: Coordinate
    public let addedAt: Date
}

public struct IntelligencePlanDocument: Codable, Sendable {
    public let version: Int
    public let workspaceId: UUID
    public let subjectType: IntelligenceSubjectType
    public let subjectId: String?
    public var stops: [IntelligencePlanStop]
}

/** Stores user-selected market references, never private metric values or session tokens. */
@MainActor public final class IntelligencePlanStore: ObservableObject {
    @Published public private(set) var stops: [IntelligencePlanStop] = []
    @Published public private(set) var message: String?
    private let defaults: UserDefaults
    private var storageKey: String?
    private var document: IntelligencePlanDocument?

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public func configure(userId: String?, workspaceId: UUID?, subjectType: IntelligenceSubjectType?, subjectId: String?) {
        stops = []; document = nil; storageKey = nil; message = nil
        guard let userId, let workspaceId, let subjectType else { return }
        let identity = [userId, workspaceId.uuidString.lowercased(), subjectType.rawValue, subjectId ?? "*"]
        let digest = SHA256.hash(data: Data(identity.joined(separator: "\u{0}").utf8)).map { String(format: "%02x", $0) }.joined()
        let key = "heat.market-plan.v1.\(digest)"
        storageKey = key
        if let data = defaults.data(forKey: key), let saved = try? JSONDecoder().decode(IntelligencePlanDocument.self, from: data),
           saved.version == 1, saved.workspaceId == workspaceId, saved.subjectType == subjectType, saved.subjectId == subjectId,
           saved.stops.count <= 8, Set(saved.stops.map(\.id)).count == saved.stops.count,
           saved.stops.allSatisfy({ !$0.id.isEmpty && $0.label.count <= 200 && $0.coordinate.lat.isFinite && $0.coordinate.lng.isFinite
               && (-85...85).contains($0.coordinate.lat) && (-180...180).contains($0.coordinate.lng) }) {
            document = saved; stops = saved.stops
        } else { document = IntelligencePlanDocument(version: 1, workspaceId: workspaceId, subjectType: subjectType, subjectId: subjectId, stops: []) }
    }

    @discardableResult public func add(_ point: IntelligencePoint) -> Bool {
        guard document != nil else { message = "Choose a verified workspace before saving markets."; return false }
        if stops.contains(where: { $0.id == point.id }) { message = "This market is already in your plan."; return true }
        guard stops.count < 8 else { message = "Your plan has eight stops. Remove a stop before adding another."; return false }
        guard point.lat.isFinite, point.lng.isFinite, (-85...85).contains(point.lat), (-180...180).contains(point.lng) else { return false }
        stops.append(IntelligencePlanStop(id: point.id, label: point.label, coordinate: Coordinate(lat: point.lat, lng: point.lng), addedAt: Date()))
        persist(); message = "Market saved to your plan."; return true
    }

    public func remove(id: String) { stops.removeAll { $0.id == id }; persist(); message = nil }
    public func move(fromOffsets offsets: IndexSet, toOffset target: Int) {
        guard target >= 0, target <= stops.count, offsets.allSatisfy({ stops.indices.contains($0) }) else { return }
        let selected = offsets.sorted().map { stops[$0] }
        for index in offsets.sorted(by: >) { stops.remove(at: index) }
        let insertion = target - offsets.filter { $0 < target }.count
        stops.insert(contentsOf: selected, at: insertion); persist()
    }
    public func clear() { stops = []; persist(); message = nil }
    public func exportJSON() -> String? {
        guard var value = document else { return nil }; value.stops = stops
        let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]; encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(value) else { return nil }; return String(data: data, encoding: .utf8)
    }
    private func persist() {
        guard let key = storageKey, var value = document else { return }
        value.stops = stops; document = value
        if let data = try? JSONEncoder().encode(value) { defaults.set(data, forKey: key) }
    }
}
