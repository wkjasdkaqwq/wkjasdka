// Friend push payloads (migration item 5), ported from
// community-friend-requests.js (FRIEND_PUSH_MESSAGES, cleanPushActorName,
// localizedFriendPushMessage, triggerFriendPush). Item 7 supplies the real
// Web Push delivery; until then the hook is a no-op injected through createApp.

export const COMMUNITY_PUSH_TITLE = "Liuyanlin Community";

interface FriendPushMessages {
    request: string;
    accepted: string;
    requestTitle: string;
    acceptedTitle: string;
}

export const FRIEND_PUSH_MESSAGES: Readonly<Record<string, Readonly<FriendPushMessages>>> = Object.freeze({
    en: {
        request: "{name} sent you a friend request.", accepted: "You and {name} are now friends.",
        requestTitle: "Friend request", acceptedTitle: "Friend request accepted"
    },
    "zh-cn": {
        request: "{name} 向你发送了好友请求。", accepted: "你和 {name} 已成为好友。",
        requestTitle: "好友请求", acceptedTitle: "好友请求已接受"
    },
    "zh-hk": {
        request: "{name} 向你發送了好友請求。", accepted: "你和 {name} 現在已成為好友。",
        requestTitle: "好友請求", acceptedTitle: "好友請求已接受"
    },
    "zh-mo": {
        request: "{name} 向你發送了好友請求。", accepted: "你和 {name} 現在已成為好友。",
        requestTitle: "好友請求", acceptedTitle: "好友請求已接受"
    },
    "zh-tw": {
        request: "{name} 向你送出了好友請求。", accepted: "你和 {name} 現在已成為好友。",
        requestTitle: "好友請求", acceptedTitle: "好友請求已接受"
    },
    fr: {
        request: "{name} vous a envoyé une demande d’amitié.", accepted: "Vous et {name} êtes désormais amis.",
        requestTitle: "Demande d’amitié", acceptedTitle: "Demande d’amitié acceptée"
    },
    de: {
        request: "{name} hat dir eine Freundschaftsanfrage gesendet.", accepted: "Du und {name} seid jetzt befreundet.",
        requestTitle: "Freundschaftsanfrage", acceptedTitle: "Freundschaftsanfrage angenommen"
    },
    ru: {
        request: "{name} отправил(-а) вам запрос в друзья.", accepted: "Вы с {name} теперь друзья.",
        requestTitle: "Запрос в друзья", acceptedTitle: "Запрос в друзья принят"
    }
});

export type FriendPushEvent = "request" | "accepted";

export interface FriendPushPayload {
    title: string;
    body: string;
    iosTitle: string;
    tag: string;
    url: string;
}

/**
 * Account id of the receiver and the push payload. Render passed the username
 * because its rows were username-keyed; account ids are stable across renames.
 */
export type SendFriendPush = (accountId: string, payload: FriendPushPayload) => unknown | Promise<unknown>;

export function cleanPushActorName(value: unknown, fallback: string): string {
    if (typeof value !== "string") return fallback;
    const name = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80);
    return name || fallback;
}

export function localizedFriendPushMessage(event: FriendPushEvent, actorName: string, locale: unknown): { body: string; iosTitle: string } {
    const normalizedLocale = typeof locale === "string" ? locale.trim().replace(/_/g, "-").toLowerCase() : "";
    const language = Object.prototype.hasOwnProperty.call(FRIEND_PUSH_MESSAGES, normalizedLocale)
        ? FRIEND_PUSH_MESSAGES[normalizedLocale]
        : FRIEND_PUSH_MESSAGES.en;
    return {
        body: (event === "accepted" ? language.accepted : language.request).replace("{name}", actorName),
        iosTitle: event === "accepted" ? language.acceptedTitle : language.requestTitle
    };
}

export function buildFriendPushPayload(event: FriendPushEvent, requestId: string, actorName: string, locale: unknown): FriendPushPayload {
    return {
        title: COMMUNITY_PUSH_TITLE,
        ...localizedFriendPushMessage(event, actorName, locale),
        tag: `community-friend-${requestId}`,
        url: "/community?tab=notification"
    };
}

/** Fire-and-forget: a failed delivery never fails the friend-request response. */
export function triggerFriendPush(
    sendPushNotification: SendFriendPush | undefined,
    logger: { error?: (...args: unknown[]) => void },
    accountId: string,
    payload: FriendPushPayload,
    eventType: "friend-request" | "friend-accepted",
    /** Workers cancel pending I/O after the response unless it is passed to ctx.waitUntil. */
    waitUntil?: (promise: Promise<unknown>) => void
): void {
    if (typeof sendPushNotification !== "function") return;
    const failed = (error: unknown) => {
        const statusCode = Number((error as { statusCode?: unknown } | null)?.statusCode);
        logger.error?.(`Community ${eventType} push delivery failed.`, Number.isInteger(statusCode) ? statusCode : "unknown");
    };
    let pending: Promise<unknown>;
    try {
        pending = Promise.resolve(sendPushNotification(accountId, payload)).catch(failed);
    } catch (error) {
        failed(error);
        return;
    }
    if (typeof waitUntil === "function") {
        try {
            waitUntil(pending);
        } catch {
            /* request context already finished: delivery keeps running best-effort */
        }
    }
}
