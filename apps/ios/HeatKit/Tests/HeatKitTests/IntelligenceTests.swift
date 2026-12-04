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
        XCTAssertNil(IntelligenceViewport(west: -125, south: 25, east: -66, north: 50, zoom: 21))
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
