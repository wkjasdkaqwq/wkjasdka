const SESSION_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_DEVICE_NAME_LENGTH = 48;

function isSessionId(value) {
    return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}

function normalizeSessionDeviceName(value) {
    if (typeof value !== "string" || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) return "";
    const name = value.trim().replace(/\s+/gu, " ");
    const length = Array.from(name).length;
    if (!length || length > MAX_DEVICE_NAME_LENGTH) return "";
    return name;
}

module.exports = { isSessionId, normalizeSessionDeviceName, MAX_DEVICE_NAME_LENGTH };
