// EXPERIMENT ONLY: not mounted or deployed. Mirrors GET /api/community/session
// in script/render/server.js. The injected middleware must be the real
// requireCommunitySession, not requireRegisteredCommunitySession: the response
// must allow a signed-in but not-yet-connected user to reach registration.
// Guard sets Cache-Control: no-store and validates source and Community session
// against the primary database. This is not registration, login, or SSO.
export function registerCommunitySessionRoute(app, { requireCommunitySession } = {}) {
    if (!app || typeof app.get !== 'function' || typeof requireCommunitySession !== 'function') {
        throw new TypeError('Invalid community session route dependencies.');
    }
    app.get('/api/community/session', requireCommunitySession, (req, res) => {
        return res.status(200).json({ success: true, username: req.communitySession.username,
            communityRegistered: req.communitySession.community_registered === true,
            expiresAt: req.communitySession.expires_at });
    });
}
