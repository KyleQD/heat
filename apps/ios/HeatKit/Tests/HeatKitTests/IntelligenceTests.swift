import XCTest
@testable import HeatKit

private let intelligenceFixture = """
{"mode":"live","generatedAt":"2026-12-04T00:00:00.000Z","layer":"listeners","period":"7d",
 "points":[
   {"id":"las-vegas","label":"Las Vegas","lat":36.17,"lng":-115.14,"value":120,"score":75,
    "unit":"listeners","confidence":"high","freshness":"fresh","observedAt":"2026-12-04T00:00:00Z",
    "sampleSize":120,"trendPct":20,"reasons":["Qualified listeners"],"metrics":{"listeners":120,"tickets_sold":null},"sourceIds":["flow"]},
   {"id":"suppressed","label":"Small market","lat":35.0,"lng":-116.0,"value":null,"score":null,
    "unit":"listeners","confidence":"unavailable","freshness":"fresh","observedAt":"2026-12-04T00:00:00Z",
    "sampleSize":null,"trendPct":null,"reasons":["Insufficient sample"],"metrics":{},"sourceIds":[]}],
 "sources":[{"id":"flow","label":"Flow","kind":"native","status":"connected","metrics":["listeners"],
    "lastUpdatedAt":"2026-12-04T00:00:00Z","attribution":null}],
 "notices":[],"summary":{"visibleMarkets":1,"totalValue":120,"unit":"listeners","strongestMarket":"Las Vegas",
    "lastObservedAt":"2026-12-04T00:00:00Z","suppressedCount":1},"modelVersion":"test"}
"""

final class IntelligenceTests: XCTestCase {
    private var viewport: IntelligenceViewport {
        IntelligenceViewport(west: -125, south: 25, east: -66, north: 50, zoom: 4)!
    }

    func testViewportRejectsInvalidBounds() {
        XCTAssertNil(IntelligenceViewport(west: 10, south: 25, east: -10, north: 50, zoom: 4))
        XCTAssertNil(IntelligenceViewport(west: -125, south: -.infinity, east: -66, north: 50, zoom: 4))
        XCTAssertNil(IntelligenceViewport(west: -125, south: 25, east: -66, north: 50, zoom: 23))
        XCTAssertEqual(viewport.bbox, "-125.0,25.0,-66.0,50.0")
    }

    func testDecodesSharedContractAndDoesNotDrawSuppressedPoints() throws {
        let dataset = try ISO8601Decoder.make().decode(IntelligenceDataset.self, from: Data(intelligenceFixture.utf8))
        XCTAssertEqual(dataset.layer, .listeners)
        XCTAssertEqual(dataset.period, .week)
        XCTAssertEqual(dataset.summary.totalValue, 120)
        XCTAssertEqual(dataset.heatPoints.count, 1)
        XCTAssertEqual(dataset.heatPoints.first?.weight, 0.75)
        XCTAssertEqual(dataset.sources.first?.id, "flow")
    }

    func testPrivateReadRequiresExistingSessionAndDoesNotMintAnonymousAuth() async {
        let api = APIClient(baseURL: URL(string: "https://api.test")!)
        let calls = CaptureBox()
        api.handler = { request in
            calls.append(request.url!.absoluteString)
            return (Data(), HTTPURLResponse(url: request.url!, statusCode: 500, httpVersion: nil, headerFields: nil)!)
        }
        do {
            _ = try await api.intelligenceMap(layer: .listeners, period: .week, viewport: viewport, workspaceId: UUID())
            XCTFail("Expected authentication failure")
        } catch let error as HEATError { XCTAssertEqual(error.code, .authRequired) }
        catch { XCTFail("Wrong error \(error)") }
        XCTAssertTrue(calls.all.isEmpty)
    }

    func testNativeRequestKeepsSessionOutOfURLAndEncodesSubjectSafely() async throws {
        let tokens = InMemoryTokenStore()
        tokens.save("heat_private-session")
        let api = APIClient(baseURL: URL(string: "https://api.test")!, tokens: tokens)
        let workspace = UUID()
        api.handler = { request in
            XCTAssertEqual(request.url?.path, "/v1/intelligence/map")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer heat_private-session")
            XCTAssertFalse(request.url!.absoluteString.contains("heat_private-session"))
            let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!.queryItems!
            XCTAssertEqual(query.filter { $0.name == "workspaceId" }.count, 1)
            XCTAssertEqual(query.first { $0.name == "subjectId" }?.value, "artist:verified-1")
            XCTAssertEqual(query.first { $0.name == "subjectType" }?.value, "artist")
            return (Data(intelligenceFixture.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        _ = try await api.intelligenceMap(layer: .listeners, period: .week, viewport: viewport,
            workspaceId: workspace, subjectId: "artist:verified-1", subjectType: .artist)
    }

    @MainActor func testAnonymousSessionAloneDoesNotUnlockPrivateLayer() {
        let tokens = InMemoryTokenStore()
        tokens.save("heat_anonymous")
        let store = IntelligenceStore(api: APIClient(baseURL: URL(string: "https://api.test")!, tokens: tokens))
        store.viewportChanged(viewport)
        store.select(.listeners)
        XCTAssertEqual(store.phase, .connectionRequired)
        XCTAssertNil(store.dataset)
        store.select(.events)
        XCTAssertEqual(store.phase, .consumerEvents)
    }

    @MainActor func testLiveSelectionRejectsDemoReply() async throws {
        let tokens = InMemoryTokenStore()
        tokens.save("heat_member")
        let api = APIClient(baseURL: URL(string: "https://api.test")!, tokens: tokens)
        api.handler = { request in
            let data = intelligenceFixture.replacingOccurrences(of: "\"mode\":\"live\"", with: "\"mode\":\"demo\"")
            return (Data(data.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let store = IntelligenceStore(api: api)
        store.configureWorkspace(id: UUID(), subjectType: .artist)
        store.viewportChanged(viewport)
        store.select(.listeners)
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertNil(store.dataset)
        guard case .failed = store.phase else { return XCTFail("Demo must not satisfy a live request") }
    }

    @MainActor func testWorkspaceChangeClearsPreviouslyLoadedDataImmediately() async throws {
        let tokens = InMemoryTokenStore()
        tokens.save("heat_member")
        let api = APIClient(baseURL: URL(string: "https://api.test")!, tokens: tokens)
        api.handler = { request in
            return (Data(intelligenceFixture.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let store = IntelligenceStore(api: api)
        store.configureWorkspace(id: UUID(), subjectType: .artist)
        store.viewportChanged(viewport)
        store.select(.listeners)
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertNotNil(store.dataset)
        store.configureWorkspace(id: nil)
        XCTAssertNil(store.dataset)
        XCTAssertEqual(store.phase, .connectionRequired)
    }
}

extension IntelligenceTests {
    func testViewportMatchesSharedFiniteLimits() {
        XCTAssertNotNil(IntelligenceViewport(west: -125, south: 25, east: -66, north: 50, zoom: 22))
        XCTAssertNotNil(IntelligenceViewport(west: -125, south: 25, east: -66, north: 50, zoom: 4.25))
        XCTAssertNil(IntelligenceViewport(west: -180, south: 25, east: 180, north: 50, zoom: 4))
        XCTAssertNil(IntelligenceViewport(west: -10, south: -40, east: 10, north: 40, zoom: 4))
        XCTAssertNil(IntelligenceViewport(west: -10, south: 70, east: 10, north: 86, zoom: 4))
        XCTAssertNil(IntelligenceViewport(west: -10, south: 0, east: 10, north: 30, zoom: .nan))
    }

    func testSemanticVocabularyIsStableAcrossThemes() {
        XCTAssertEqual(IntelligenceLayer.events.label, "Upcoming events")
        XCTAssertEqual(IntelligenceLayer.listeners.label, "Audience")
        XCTAssertEqual(IntelligenceLayer.allCases.map(\.colorHex), ["#ff873f", "#ff604f", "#a78bfa", "#f472b6", "#e7bd63", "#46c9d1"])
    }

    func testEvidenceFieldsAreDecodedWithoutInventingMissingValues() throws {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(intelligenceFixture.utf8)) as? [String: Any])
        var points = try XCTUnwrap(object["points"] as? [[String: Any]])
        points[0]["metricDefinition"] = "source-listener-cohort-v1"
        points[0]["periodStart"] = "2026-11-27T00:00:00Z"
        points[0]["periodEnd"] = "2026-12-04T00:00:00Z"
        points[0]["comparison"] = ["eligible": false, "key": NSNull(), "reasons": ["Different source definitions"], "components": ["listeners"]]
        points[0]["provenance"] = ["sourceObservedAt": "2026-12-04T00:00:00Z", "sourceSyncedAt": NSNull(), "scoreCalculatedAt": "2026-12-04T00:00:00Z", "scoreModelVersion": "cohort-v2", "observationIds": ["aggregate-1"], "metricDefinitions": ["source-listener-cohort-v1"]]
        object["points"] = points
        let result = try ISO8601Decoder.make().decode(IntelligenceDataset.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertEqual(result.points[0].comparison?.eligible, false)
        XCTAssertEqual(result.points[0].provenance?.scoreModelVersion, "cohort-v2")
        XCTAssertNil(result.points[0].provenance?.sourceSyncedAt)
        XCTAssertEqual(result.points[0].metricDefinition, "source-listener-cohort-v1")
        XCTAssertNil(result.points[1].value)
    }

    @MainActor func testMarketPlanSurvivesDataChangesAndIsScopedToVerifiedIdentity() throws {
        let suite = "heat-plan-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let plan = IntelligencePlanStore(defaults: defaults)
        let workspace = UUID()
        let dataset = try ISO8601Decoder.make().decode(IntelligenceDataset.self, from: Data(intelligenceFixture.utf8))
        XCTAssertFalse(plan.add(dataset.points[0]))
        plan.configure(userId: "verified-user-a", workspaceId: workspace, subjectType: .artist, subjectId: "artist-a")
        XCTAssertTrue(plan.add(dataset.points[0])); XCTAssertTrue(plan.add(dataset.points[0]))
        XCTAssertEqual(plan.stops.count, 1)
        let exported = try XCTUnwrap(plan.exportJSON())
        XCTAssertTrue(exported.contains("Las Vegas"))
        XCTAssertFalse(exported.contains("listeners")); XCTAssertFalse(exported.contains("confidence")); XCTAssertFalse(exported.contains("heat_"))
        plan.configure(userId: "verified-user-b", workspaceId: workspace, subjectType: .artist, subjectId: "artist-a")
        XCTAssertTrue(plan.stops.isEmpty)
        plan.configure(userId: "verified-user-a", workspaceId: workspace, subjectType: .artist, subjectId: "artist-b")
        XCTAssertTrue(plan.stops.isEmpty)
        plan.configure(userId: "verified-user-a", workspaceId: workspace, subjectType: .artist, subjectId: "artist-a")
        XCTAssertEqual(plan.stops.map(\.id), ["las-vegas"])
        plan.configure(userId: nil, workspaceId: nil, subjectType: nil, subjectId: nil)
        XCTAssertTrue(plan.stops.isEmpty); XCTAssertNil(plan.exportJSON())
    }

    @MainActor func testMarketPlanHasAnExplicitLimitAndSupportsOrderedRemoval() throws {
        let suite = "heat-plan-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let plan = IntelligencePlanStore(defaults: defaults)
        plan.configure(userId: "user", workspaceId: UUID(), subjectType: .artist, subjectId: nil)
        for index in 0..<9 {
            let fixture = intelligenceFixture.replacingOccurrences(of: "las-vegas", with: "market-\(index)")
            let point = try ISO8601Decoder.make().decode(IntelligenceDataset.self, from: Data(fixture.utf8)).points[0]
            XCTAssertEqual(plan.add(point), index < 8)
        }
        XCTAssertEqual(plan.stops.count, 8)
        XCTAssertTrue(plan.message?.contains("eight stops") == true)
        plan.move(fromOffsets: IndexSet(integer: 7), toOffset: 0)
        XCTAssertEqual(plan.stops.first?.id, "market-7")
        plan.remove(id: "market-7")
        XCTAssertEqual(plan.stops.count, 7); XCTAssertEqual(plan.stops.first?.id, "market-0")
    }

    @MainActor func testWorkspaceSelectionComesFromTheAuthenticatedEndpoint() async throws {
        let tokens = InMemoryTokenStore(); tokens.save("heat_linked-member")
        let api = APIClient(baseURL: URL(string: "https://api.test")!, tokens: tokens)
        let workspace = UUID()
        api.handler = { request in
            XCTAssertEqual(request.url?.path, "/v1/intelligence/workspaces")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer heat_linked-member")
            let body = "{\"userId\":\"verified-user\",\"workspaces\":[{\"id\":\"\(workspace.uuidString)\",\"name\":\"Verified workspace\",\"role\":\"viewer\",\"subjects\":[{\"subjectType\":\"artist\",\"subjectId\":\"artist-1\",\"label\":\"Artist One\"}]}]}"
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let store = IntelligenceStore(api: api)
        await store.loadWorkspaces()
        XCTAssertEqual(store.verifiedUserId, "verified-user"); XCTAssertEqual(store.workspaceId, workspace)
        XCTAssertEqual(store.subjectType, .artist); XCTAssertNil(store.subjectId)
        store.disconnect()
        XCTAssertNil(api.currentToken); XCTAssertNil(store.verifiedUserId); XCTAssertNil(store.workspaceId)
        XCTAssertTrue(store.workspaces.isEmpty)
    }

    func testTypedRecoveryPreservesConnectionAndViewportFailures() async throws {
        let api = APIClient(baseURL: URL(string: "https://api.test")!)
        api.handler = { request in
            return (Data("{\"error\":{\"code\":\"CONNECTION_REQUIRED\",\"message\":\"private provider detail\"}}".utf8), HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!)
        }
        do {
            _ = try await api.get(IntelligenceWorkspaceResponse.self, path: "/v1/intelligence/workspaces")
            XCTFail("Expected a typed connection failure")
        } catch let error as HEATError {
            XCTAssertEqual(error.code, .connectionRequired); XCTAssertEqual(error.recoveryAction, .connect)
            XCTAssertFalse(error.recoveryMessage.contains("private provider"))
        }
        XCTAssertEqual(HEATError(code: .viewportTooBroad, message: "internal").recoveryAction, .narrowQuery)
        XCTAssertEqual(HEATError(code: .invalidViewport, message: "internal").recoveryAction, .narrowQuery)
    }
}
