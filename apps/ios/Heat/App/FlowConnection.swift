import AuthenticationServices
import SwiftUI
import HeatKit

/// Uses the host's existing Flow session. The verifier lives only in memory
/// until its single-use code has been exchanged with HEAT.
@MainActor final class FlowConnection: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    @Published private(set) var isConnecting = false
    @Published private(set) var message: String?
    let loginURL: URL?
    private let api: APIClient
    private let intelligence: IntelligenceStore
    private let session: SessionStore
    private let stars: StarStore
    private var generation = 0
    private var webSession: ASWebAuthenticationSession?

    init(api: APIClient, intelligence: IntelligenceStore, session: SessionStore, stars: StarStore, configuredURL: String?) {
        self.api = api; self.intelligence = intelligence; self.session = session; self.stars = stars
        if let raw = configuredURL, let url = URL(string: raw),
           (try? HeatIdentityAuthorization(loginURL: url)) != nil { loginURL = url }
        else { loginURL = nil }
        super.init()
    }

    func connect() {
        guard !isConnecting else { return }
        guard let loginURL else {
            message = "Flow sign-in is not enabled in this build. Your workspace owner must configure the trusted Flow connection."
            return
        }
        do {
            let request = try HeatIdentityAuthorization(loginURL: loginURL)
            generation += 1; let attempt = generation
            isConnecting = true; message = nil
            let browser = ASWebAuthenticationSession(url: request.authorizationURL, callbackURLScheme: "heat") { [weak self] callback, error in
                Task { @MainActor in
                    guard let self, self.generation == attempt else { return }
                    defer { if self.generation == attempt { self.webSession = nil; self.isConnecting = false } }
                    if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { return }
                    guard let callback, error == nil else {
                        self.message = "Flow sign-in could not finish. Please try again."; return
                    }
                    do {
                        let code = try request.code(from: callback)
                        let linked = try await self.api.completeIdentityAuthorization(code: code, verifier: request.verifier)
                        guard self.generation == attempt else {
                            if self.api.currentToken == linked.token { self.api.clearSession() }; return
                        }
                        self.stars.resetForIdentityChange()
                        self.session.refreshSessionState()
                        await self.intelligence.loadWorkspaces()
                        _ = await self.stars.hydrateFromServer()
                    } catch {
                        self.message = (error as? HEATError)?.recoveryMessage ?? "Flow sign-in could not finish. Please try again."
                    }
                }
            }
            browser.presentationContextProvider = self
            // Reuse the person's own Flow login; no separate HEAT password.
            browser.prefersEphemeralWebBrowserSession = false
            webSession = browser
            if !browser.start() {
                webSession = nil; isConnecting = false; message = "Open HEAT in the foreground, then try signing in again."
            }
        } catch { message = "The configured Flow sign-in address is invalid."; isConnecting = false }
    }

    func disconnect() async {
        generation += 1
        webSession?.cancel(); webSession = nil; isConnecting = false
        let previousToken = api.currentToken
        intelligence.disconnect(); stars.resetForIdentityChange(); session.refreshSessionState(); message = nil
        do { if let previousToken { try await api.logoutIdentity(token: previousToken) } }
        catch { message = "Signed out on this device. The server could not be reached to revoke the session; its existing expiry still applies." }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first(where: { $0.activationState == .foregroundActive })?.windows.first(where: \.isKeyWindow)
            ?? scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }
}
