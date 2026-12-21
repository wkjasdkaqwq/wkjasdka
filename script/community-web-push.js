(function (window) {
    'use strict';

    const SUBSCRIPTIONS_PATH = '/community-api/push-subscriptions';
    const PUBLIC_KEY_PATH = `${SUBSCRIPTIONS_PATH}/public-key`;
    const SERVICE_WORKER_PATH = '/service-worker.js';

    function pushError(feedbackKey, message) {
        const error = new Error(message || feedbackKey);
        error.feedbackKey = feedbackKey;
        return error;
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

    async function fetchPublicKey() {
        const response = await window.fetch(PUBLIC_KEY_PATH, {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            headers: { Accept: 'application/json' }
        });
        if (!response.ok) throw pushError('communityNotificationLoadError', 'The push service is not configured.');
        const result = await response.json();
        return base64UrlToUint8Array(result?.publicKey);
    }

    async function saveSubscription(subscription) {
        const response = await window.fetch(SUBSCRIPTIONS_PATH, {
            method: 'POST',
            credentials: 'include',
            cache: 'no-store',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify(subscription.toJSON())
        });
        if (!response.ok) throw pushError('communityNotificationLoadError', 'The push subscription could not be saved.');
    }

    function sameApplicationServerKey(subscription, expectedKey) {
        const currentKey = subscription.options?.applicationServerKey;
        if (!currentKey) return true;
        const currentBytes = new Uint8Array(currentKey);
        return currentBytes.length === expectedKey.length
            && currentBytes.every((byte, index) => byte === expectedKey[index]);
    }

    async function subscribe() {
        // Keep the permission request directly in the user's click flow.
        await requestPermission();
        const applicationServerKey = await fetchPublicKey();
        const registration = await window.navigator.serviceWorker.register(
            SERVICE_WORKER_PATH,
            { scope: '/' }
        );
        await window.navigator.serviceWorker.ready;

        let subscription = await registration.pushManager.getSubscription();
        if (subscription && !sameApplicationServerKey(subscription, applicationServerKey)) {
            await subscription.unsubscribe();
            subscription = null;
        }
        if (!subscription) {
            subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey
            });
        }
        await saveSubscription(subscription);
        return subscription;
    }

    async function syncExistingSubscription() {
        if (window.Notification?.permission !== 'granted'
            || !window.navigator?.serviceWorker
            || !window.PushManager) return false;
        const registration = await window.navigator.serviceWorker.getRegistration('/');
        if (!registration?.pushManager) return false;
        const subscription = await registration.pushManager.getSubscription();
        if (!subscription) return false;
        await saveSubscription(subscription);
        return true;
    }

    window.CommunityWebPush = Object.freeze({
        base64UrlToUint8Array,
        subscribe,
        syncExistingSubscription
    });
})(window);
