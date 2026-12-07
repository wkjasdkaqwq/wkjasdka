const crypto = require("crypto");

function normalizeE164Phone(value) {
    if (typeof value !== "string") return "";
    const phone = value.trim();
    return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : "";
}

function maskPhoneNumber(phone) {
    if (typeof phone !== "string" || !/^\+[1-9]\d{7,14}$/.test(phone)) return null;
    return `${phone.slice(0, 3)}${"•".repeat(Math.max(3, phone.length - 5))}${phone.slice(-2)}`;
}

function createOtpUserId() {
    return crypto.randomBytes(24).toString("hex");
}

function getClientIp(req) {
    return typeof req.ip === "string" && req.ip ? req.ip : "unknown";
}

module.exports = { normalizeE164Phone, maskPhoneNumber, createOtpUserId, getClientIp };
