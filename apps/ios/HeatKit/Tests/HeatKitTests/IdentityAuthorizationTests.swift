import XCTest
@testable import HeatKit

final class IdentityAuthorizationTests: XCTestCase {
    private let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    private let state = String(repeating: "s", count: 43)

    func testPKCEUsesS256AndNeverPutsVerifierInURL() throws {
        let request = try HeatIdentityAuthorization(loginURL: URL(string: "https://flow.test/heat/connect")!, verifier: verifier, state: state)
        let query = try XCTUnwrap(URLComponents(url: request.authorizationURL, resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(query.first { $0.name == "code_challenge" }?.value, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        XCTAssertEqual(query.first { $0.name == "code_challenge_method" }?.value, "S256")
        XCTAssertEqual(query.first { $0.name == "redirect_uri" }?.value, "heat://connect")
        XCTAssertEqual(query.first { $0.name == "client_id" }?.value, "heat-ios")
        XCTAssertFalse(request.authorizationURL.absoluteString.contains(verifier))
        XCTAssertEqual(query.count, 5)
    }

    func testCallbackRequiresExactStateAndOnlyAnAuthorizationCode() throws {
        let request = try HeatIdentityAuthorization(loginURL: URL(string: "https://flow.test/heat/connect")!, verifier: verifier, state: state)
        let code = String(repeating: "c", count: 43)
        XCTAssertEqual(try request.code(from: URL(string: "heat://connect?code=\(code)&state=\(state)")!), code)
        for url in ["heat://connect?code=\(code)&state=wrong", "heat://connect?code=\(code)&state=\(state)&token=heat_secret", "heat://connect?code=\(code)&code=\(code)&state=\(state)", "heat://evil?code=\(code)&state=\(state)", "https://connect?code=\(code)&state=\(state)"] {
            XCTAssertThrowsError(try request.code(from: URL(string: url)!))
        }
    }

    func testTrustedLoginURLRequiresCleanHTTPSAndSecureEntropy() {
        for url in ["http://flow.test/heat/connect", "https://secret@flow.test/heat/connect", "https://flow.test/heat/connect?token=secret", "https://flow.test/heat/connect#extra"] {
            XCTAssertThrowsError(try HeatIdentityAuthorization(loginURL: URL(string: url)!, verifier: verifier, state: state))
        }
        XCTAssertThrowsError(try HeatIdentityAuthorization(loginURL: URL(string: "https://flow.test/heat/connect")!, verifier: "too-short", state: state))
    }

    func testCodeExchangeKeepsSecretsInBodyAndStoresOnlyTheReturnedSession() async throws {
        let tokens = InMemoryTokenStore()
        let api = APIClient(baseURL: URL(string: "https://api.test")!, tokens: tokens)
        let expiry = ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))
        let expectedVerifier = verifier
        api.handler = { request in
            XCTAssertEqual(request.httpMethod, "POST"); XCTAssertEqual(request.url?.path, "/v1/identity/token")
            XCTAssertNil(request.url?.query)
            XCTAssertFalse(request.url!.absoluteString.contains(expectedVerifier))
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: String])
            XCTAssertEqual(body["verifier"], expectedVerifier); XCTAssertEqual(body["clientId"], "heat-ios")
            XCTAssertEqual(body["redirectUri"], "heat://connect")
            let result = "{\"token\":\"heat_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\",\"userId\":\"11111111-1111-4111-8111-111111111111\",\"expiresAt\":\"\(expiry)\"}"
            return (Data(result.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let linked = try await api.completeIdentityAuthorization(code: String(repeating: "c", count: 43), verifier: verifier)
        XCTAssertEqual(linked.userId, "11111111-1111-4111-8111-111111111111"); XCTAssertEqual(tokens.load(), "heat_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    }

    func testLogoutUsesExistingBearerSessionAndNoURLCredential() async throws {
        let tokens = InMemoryTokenStore(); tokens.save("heat_member")
        let api = APIClient(baseURL: URL(string: "https://api.test")!, tokens: tokens)
        api.handler = { request in
            XCTAssertEqual(request.url?.path, "/v1/identity/logout"); XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer heat_member")
            XCTAssertNil(request.url?.query)
            return (Data(), HTTPURLResponse(url: request.url!, statusCode: 204, httpVersion: nil, headerFields: nil)!)
        }
        api.clearSession()
        try await api.logoutIdentity(token: "heat_member")
        XCTAssertNil(api.currentToken)
    }
}
