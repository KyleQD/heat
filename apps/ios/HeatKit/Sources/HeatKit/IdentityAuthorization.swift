import Foundation
import CryptoKit
import Security

/** Ephemeral PKCE request; never persist or log the verifier or authorization code. */
public struct HeatIdentityAuthorization: Sendable {
    public let authorizationURL: URL
    public let verifier: String
    public let state: String

    public init(loginURL: URL) throws {
        try self.init(loginURL: loginURL, verifier: Self.random(), state: Self.random())
    }

    /// Explicit entropy parameters permit deterministic security-contract tests.
    public init(loginURL: URL, verifier: String, state: String) throws {
        guard loginURL.scheme == "https", loginURL.host != nil, loginURL.user == nil, loginURL.password == nil,
              loginURL.query == nil, loginURL.fragment == nil,
              verifier.range(of: "^[A-Za-z0-9._~-]{43,128}$", options: .regularExpression) != nil,
              state.range(of: "^[A-Za-z0-9_-]{43,128}$", options: .regularExpression) != nil,
              var components = URLComponents(url: loginURL, resolvingAgainstBaseURL: false) else {
            throw HEATError(code: .invalidRequest, message: "Configure the approved HTTPS Flow sign-in address.")
        }
        self.verifier = verifier; self.state = state
        let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        components.queryItems = [URLQueryItem(name: "client_id", value: "heat-ios"), URLQueryItem(name: "redirect_uri", value: "heat://connect"),
            URLQueryItem(name: "code_challenge", value: challenge), URLQueryItem(name: "code_challenge_method", value: "S256"), URLQueryItem(name: "state", value: state)]
        guard let url = components.url else { throw HEATError(code: .invalidRequest, message: "Invalid sign-in address") }
        authorizationURL = url
    }

    public func code(from callback: URL) throws -> String {
        guard callback.scheme == "heat", callback.host == "connect", callback.path.isEmpty,
              callback.user == nil, callback.password == nil, callback.port == nil, callback.fragment == nil,
              let query = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
              query.count == 2, Set(query.map(\.name)) == Set(["code", "state"]),
              query.first(where: { $0.name == "state" })?.value == state,
              let code = query.first(where: { $0.name == "code" })?.value,
              code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            throw HEATError(code: .invalidRequest, message: "This sign-in response does not match your request. Start again.")
        }
        return code
    }

    private static func random() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw HEATError(code: .internalError, message: "Could not start a secure sign-in request.")
        }
        return Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}
