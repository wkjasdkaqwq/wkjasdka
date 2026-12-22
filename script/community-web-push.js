(function (window) {
    'use strict';

    const SUBSCRIPTIONS_PATH = '/community-api/push-subscriptions';
    const PUBLIC_KEY_PATH = `${SUBSCRIPTIONS_PATH}/public-key`;
    const SERVICE_WORKER_PATH = '/service-worker.js?v=20261221-community-ios-event-title-v1';
    const STAGE_WAIT_MS = 15000;
    const PUSH_SUBSCRIBE_RETRY_DELAYS_MS = [500, 1500];
    const SAFE_ERROR_NAMES = new Set([
        'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError',
        'AbortError', 'ConstraintError', 'DataCloneError', 'DataError', 'EncodingError',
        'InvalidAccessError', 'InvalidStateError', 'NetworkError', 'NotAllowedError',
        'NotFoundError', 'NotReadableError', 'NotSupportedError', 'OperationError',
        'QuotaExceededError', 'SecurityError', 'TimeoutError', 'UnknownError'
    ]);
    const SAFE_FEEDBACK_KEYS = new Set([
        'communityNotificationLoadError',
        'communityNotificationPermissionUnsupported',
        'communityNotificationPermissionBlocked'
    ]);

    function isIOS() {
        try {
            const navigator = window.navigator;
            return /iPhone|iPad|iPod/i.test(navigator?.userAgent || '')
                || (navigator?.platform === 'MacIntel' && navigator?.maxTouchPoints > 1);
        } catch (_) { return false; }
    }

    function serviceWorkerPath() {
        return `${SERVICE_WORKER_PATH}${isIOS() ? '&platform=ios' : ''}`;
    }

    let workerUpdateInFlight = null;
    function updateExistingIOSWorker() {
        if (!isIOS() || !window.navigator?.serviceWorker || workerUpdateInFlight) return workerUpdateInFlight;
        const serviceWorker = window.navigator.serviceWorker;
        workerUpdateInFlight = Promise.resolve().then(async () => {
            const registration = await serviceWorker.getRegistration('/');
            if (!registration) return;
            const origin = window.location.origin;
            const scope = new URL(registration.scope);
            if (scope.origin !== origin || scope.pathname !== '/') return;
            const workers = [registration.active, registration.waiting, registration.installing].filter(Boolean);
            const ours = workers.some(worker => {
                const url = new URL(worker.scriptURL, origin);
                return url.origin === origin && url.pathname === '/service-worker.js';
            });
            if (!ours) return;
            const target = new URL(serviceWorkerPath(), origin).href;
            if (workers.some(worker => worker.scriptURL === target)) return;
            // Updating an existing registration does not request permission or resubscribe.
            await serviceWorker.register(serviceWorkerPath(), { scope: '/', updateViaCache: 'none' });
        }).catch(() => {
            // Keep navigation and existing push subscriptions independent of update failures.
        }).finally(() => { workerUpdateInFlight = null; });
        return workerUpdateInFlight;
    }

    window.addEventListener?.('pageshow', () => { void updateExistingIOSWorker(); });
    window.document?.addEventListener('visibilitychange', () => {
        if (window.document.visibilityState === 'visible') void updateExistingIOSWorker();
    });

    function pushError(feedbackKey, message) {
        const error = new Error(message || feedbackKey);
        error.feedbackKey = feedbackKey;
        return error;
    }

    function withDiagnostic(error, stage, status = null) {
        // Never mutate or expose the original rejection: it may be a primitive,
        // frozen, or contain sensitive browser/subscription details.
        let name;
        let feedbackKey;
        try { name = error?.name; } catch (_) { /* An error can have throwing accessors. */ }
        try { feedbackKey = error?.feedbackKey; } catch (_) { /* Ignore unsafe feedback. */ }
        const safeName = SAFE_ERROR_NAMES.has(name) ? name : '';
        const safeStatus = Number.isInteger(status) && status >= 100 && status <= 599
            ? `:HTTP_${status}` : '';
        const result = new Error('The push operation could not be completed.');
        if (safeName) result.name = safeName;
        if (SAFE_FEEDBACK_KEYS.has(feedbackKey)) result.feedbackKey = feedbackKey;
        result.diagnosticCode = `${stage}${safeStatus}${safeStatus || !safeName ? '' : `:${safeName}`}`;
        return result;
    }

    function stageObserver(options) {
        try {
            const onStage = options?.onStage;
            return typeof onStage === 'function' ? onStage : null;
        }
        catch (_) { return null; }
    }

    function notifyStage(onStage, stage, state) {
        if (!onStage) return;
        try {
            // Ignore both synchronous exceptions and rejected async observers.
            Promise.resolve(onStage({ stage, state })).catch(() => {});
        } catch (_) { /* Diagnostics must not affect the operation. */ }
    }

    async function runStage(stage, callback, onStage) {
        notifyStage(onStage, stage, 'started');
        let timer = null;
        if (onStage) {
            timer = window.setTimeout(() => {
                timer = null;
                notifyStage(onStage, stage, 'waiting');
            }, STAGE_WAIT_MS);
        }
        try {
            return await callback();
        } catch (error) {
            throw withDiagnostic(error, stage);
        } finally {
            if (timer !== null) window.clearTimeout(timer);
        }
    }

    function base64UrlToUint8Array(value) {
        if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{80,100}$/.test(value)) {
            throw pushError('communityNotificationLoadError', 'The VAPID public key is invalid.');
        }
        const padding = '='.repeat((4 - value.length % 4) % 4);
        const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
        const raw = window.atob(base64);
        return Uint8Array.from(raw, character => character.charCodeAt(0));
    }

    function assertPushSupport() {
        if (window.isSecureContext === false
            || !window.Notification
            || typeof window.Notification.requestPermission !== 'function'
            || !window.PushManager
            || !window.navigator?.serviceWorker) {
            throw pushError('communityNotificationPermissionUnsupported', 'Web Push is not supported here.');
        }
    }

    async function requestPermission() {
        assertPushSupport();
        if (window.Notification.permission === 'granted') return;
        if (window.Notification.permission === 'denied') {
            throw pushError('communityNotificationPermissionBlocked', 'Notification permission is blocked.');
        }
        const permission = await window.Notification.requestPermission();
        if (permission !== 'granted') {
            throw pushError(
                permission === 'denied'
                    ? 'communityNotificationPermissionBlocked'
                    : 'communityNotificationLoadError',
                'Notification permission was not granted.'
            );
        }
    }

    async function fetchPublicKey(onStage) {
        const fetched = await runStage('vapid_fetch', async () => {
            const response = await window.fetch(PUBLIC_KEY_PATH, {
                method: 'GET',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json' }
            });
            const ok = response.ok;
            return { response, ok, status: ok ? null : response.status };
        }, onStage);
        if (!fetched.ok) {
            throw withDiagnostic(pushError('communityNotificationLoadError', 'The push service is not configured.'), 'vapid_fetch', fetched.status);
        }
        const result = await runStage('vapid_response', () => fetched.response.json(), onStage);
        return runStage('vapid_key_validation', () => base64UrlToUint8Array(result?.publicKey), onStage);
    }

    async function saveSubscription(subscription, onStage) {
        const saved = await runStage('subscription_save', async () => {
            const response = await window.fetch(SUBSCRIPTIONS_PATH, {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify(subscription.toJSON())
            });
            const ok = response.ok;
            return { ok, status: ok ? null : response.status };
        }, onStage);
        if (!saved.ok) {
            throw withDiagnostic(pushError('communityNotificationLoadError', 'The push subscription could not be saved.'), 'subscription_save', saved.status);
        }
    }

    function sameApplicationServerKey(subscription, expectedKey) {
        const currentKey = subscription.options?.applicationServerKey;
        if (!currentKey) return true;
        const currentBytes = new Uint8Array(currentKey);
        return currentBytes.length === expectedKey.length
            && currentBytes.every((byte, index) => byte === expectedKey[index]);
    }

    function classifyPushAbort(error) {
        let name;
        let message;
        try { name = error?.name; message = error?.message; } catch (_) { return 'AbortOther'; }
        if (name !== 'AbortError' || typeof message !== 'string' || message.length > 1024) return 'AbortOther';
        // Map only fixed Chromium messages to fixed codes. Never retain the message.
        const known = [
            ['Subscription failed - no active Service Worker', 'AbortNoActiveWorker'],
            ['Registration failed - no Service Worker', 'AbortNoServiceWorker'],
            ['Registration failed - push service not available', 'AbortPushServiceUnavailable'],
            ['Registration failed - registration limit has been reached', 'AbortRegistrationLimit'],
            ['Registration failed - push service error', 'AbortPushServiceError'],
            ['Registration failed - could not connect to push server', 'AbortNetworkFailure'],
            ['Registration failed - storage error', 'AbortStorageError'],
            ['Registration failed - storage corrupt', 'AbortStorageCorrupt'],
            ['Registration failed - could not retrieve the public key', 'AbortPublicKeyUnavailable'],
            ['Registration failed - renderer shutdown', 'AbortRendererShutdown'],
            ['Registration failed - missing applicationServerKey, and gcm_sender_id not found in manifest', 'AbortNoServerKey'],
            ['Registration failed - missing applicationServerKey, and manifest empty or missing', 'AbortNoServerKey'],
            ['Registration failed - GCM Sender IDs are no longer supported, please upgrade to VAPID authentication instead', 'AbortUnsupportedSender'],
            ['The service worker context is not available.', 'AbortWorkerContextUnavailable']
        ];
        return known.find(([text]) => message === text || message.endsWith(`: ${text}`))?.[1] || 'AbortOther';
    }

    async function subscribeWithAbortRetry(registration, applicationServerKey, onStage) {
        for (let attempt = 0; ; attempt += 1) {
            let abortCategory = 'AbortOther';
            try {
                return await runStage('push_manager_subscribe', async () => {
                    try {
                        return await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
                    } catch (error) {
                        abortCategory = classifyPushAbort(error);
                        throw error;
                    }
                }, onStage);
            } catch (error) {
                const delay = PUSH_SUBSCRIBE_RETRY_DELAYS_MS[attempt];
                if (error?.name === 'AbortError') error.pushAbortCategory = abortCategory;
                if (error?.name !== 'AbortError' || delay === undefined) throw error;

                await new Promise(resolve => window.setTimeout(resolve, delay));
                // Some push services can reject after the subscription was created.
                // Reuse a matching subscription instead of creating a duplicate.
                const current = await runStage('push_subscription_lookup', () => registration.pushManager.getSubscription(), onStage);
                if (current) {
                    if (sameApplicationServerKey(current, applicationServerKey)) return current;
                    // Do not replace a subscription that appeared concurrently.
                    throw error;
                }
            }
        }
    }

    async function subscribe(options = {}) {
        const onStage = stageObserver(options);
        // Keep the permission request directly in the user's click flow.
        await runStage('permission', requestPermission, onStage);
        const applicationServerKey = await fetchPublicKey(onStage);
        const registration = await runStage('service_worker_register', () => window.navigator.serviceWorker.register(
            serviceWorkerPath(),
            { scope: '/', updateViaCache: 'none' }
        ), onStage);
        await runStage('service_worker_ready', () => window.navigator.serviceWorker.ready, onStage);

        const existing = await runStage('push_subscription_lookup', async () => {
            const subscription = await registration.pushManager.getSubscription();
            return { subscription, matches: !subscription || sameApplicationServerKey(subscription, applicationServerKey) };
        }, onStage);
        let subscription = existing.subscription;
        if (subscription && !existing.matches) {
            await runStage('push_subscription_replace', () => subscription.unsubscribe(), onStage);
            subscription = null;
        }
        if (!subscription) {
            subscription = await subscribeWithAbortRetry(registration, applicationServerKey, onStage);
        }
        await saveSubscription(subscription, onStage);
        return subscription;
    }

    async function syncExistingSubscription(options = {}) {
        const onStage = stageObserver(options);
        try {
            if (window.Notification?.permission !== 'granted'
                || !window.navigator?.serviceWorker
                || !window.PushManager) return false;
        } catch (error) {
            throw withDiagnostic(error, 'subscription_check');
        }
        const existingRegistration = await runStage('service_worker_get_registration', async () => {
            return window.navigator.serviceWorker.getRegistration('/');
        }, onStage);
        if (!existingRegistration) return false;
        const registration = await runStage('service_worker_register', async () => {
            const updated = await window.navigator.serviceWorker.register(
                serviceWorkerPath(),
                { scope: '/', updateViaCache: 'none' }
            );
            return { pushManager: updated?.pushManager || existingRegistration.pushManager };
        }, onStage);
        const pushManager = registration.pushManager;
        if (!pushManager) return false;
        const subscription = await runStage('push_subscription_lookup', () => pushManager.getSubscription(), onStage);
        if (!subscription) return false;
        await saveSubscription(subscription, onStage);
        return true;
    }

    // Short-lived diagnostics: inspect only, never register or alter a subscription.
    async function inspectSetup({ onResult } = {}) {
        function emit(stage, detail) {
            if (typeof onResult !== 'function') return;
            try { Promise.resolve(onResult({ stage, outcome: 'succeeded', detail })).catch(() => {}); }
            catch (_) { /* Diagnostics must not affect the page. */ }
        }

        async function inspectWorker() {
            try {
                const serviceWorker = window.navigator?.serviceWorker;
                if (!serviceWorker || typeof serviceWorker.getRegistration !== 'function') return 'WorkerInspectFailed';
                const root = await serviceWorker.getRegistration('/');
                if (!root) return 'WorkerMissing';
                const scope = new URL(root.scope);
                if (scope.origin !== window.location.origin || scope.pathname !== '/') return 'WorkerUnexpectedScript';
                const worker = root.active || root.waiting || root.installing;
                if (worker) {
                    const script = new URL(worker.scriptURL, window.location.origin);
                    if (script.origin !== window.location.origin || script.pathname !== '/service-worker.js') {
                        return 'WorkerUnexpectedScript';
                    }
                }
                const page = await serviceWorker.getRegistration(window.location.href);
                const same = !!page && page.scope === root.scope;
                return root.active
                    ? (same ? 'WorkerActiveSameScope' : 'WorkerActiveOtherScope')
                    : (same ? 'WorkerInactiveSameScope' : 'WorkerInactiveOtherScope');
            } catch (_) { return 'WorkerInspectFailed'; }
        }

        async function inspectKey() {
            try {
                const key = await fetchPublicKey(null);
                if (key.length !== 65 || key[0] !== 4) return 'KeyBadFormat';
                const subtle = window.crypto?.subtle;
                if (!subtle || typeof subtle.importKey !== 'function') return 'KeyImportUnsupported';
                try {
                    await subtle.importKey('raw', key, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
                    return 'KeyValid';
                } catch (_) { return 'KeyImportFailed'; }
            } catch (error) {
                return error?.diagnosticCode?.startsWith('vapid_key_validation:') ? 'KeyBadFormat' : 'KeyUnavailable';
            }
        }

        // Report independently: a stalled network request must not hide worker state.
        await Promise.all([
            inspectWorker().then(detail => emit('android_worker_inspect', detail)),
            inspectKey().then(detail => emit('android_key_inspect', detail))
        ]);
    }

    window.CommunityWebPush = Object.freeze({
        base64UrlToUint8Array,
        subscribe,
        syncExistingSubscription,
        inspectSetup
    });
})(window);
