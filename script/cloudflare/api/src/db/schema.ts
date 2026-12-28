// Drizzle schema for the production D1 database (migrations 0001 + 0002).
//
// Column modes replicate the value shapes node-postgres returned on Render, so
// route logic reads the same JavaScript types as before:
//   * timestamps: TEXT ISO-8601 in SQLite, Date objects in JS (customType)
//   * booleans:   INTEGER 0/1 in SQLite, boolean in JS (integer mode "boolean")
//   * json:       TEXT JSON in SQLite, parsed value in JS (text mode "json")
//   * bytea:      BLOB in SQLite, Buffer in JS (blob mode "buffer")
//   * dates:      TEXT YYYY-MM-DD, string in JS
// Writing: timestamps accept Date or ISO string; booleans must be real booleans;
// json columns must be given the parsed value (arrays/objects), never a string.
//
// CHECK constraints, indexes and DEFAULT expressions live in the SQL
// migrations (they are the source of truth for DDL). test/schema.test.ts
// verifies this file against a database built from migrations: table names,
// column names/order/notnull/pk and foreign keys must match exactly.

import { desc, sql } from "drizzle-orm";
import {
    blob,
    customType,
    index,
    integer,
    primaryKey,
    sqliteTable,
    text,
    unique,
    uniqueIndex,
    type AnySQLiteColumn
} from "drizzle-orm/sqlite-core";

// Fixed-width UTC instant (YYYY-MM-DDTHH:MM:SS.SSSZ) stored as TEXT.
const timestamp = customType<{ data: Date; driverData: string }>({
    dataType: () => "text",
    fromDriver: value => new Date(value),
    // Strings are accepted as-is (code that already has an ISO string), Dates are converted.
    toDriver: value => (value instanceof Date ? value.toISOString() : value)
});

const nowDefault = () => sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const cascade = { onDelete: "cascade" } as const;

// login_users -----------------------------------------------------------------
export const loginUsers = sqliteTable("login_users", {
    username: text("username").primaryKey(),
    usernameKey: text("username_key").notNull().unique(),
    accountId: text("account_id").notNull().unique(),
    passwordSalt: text("password_salt").notNull(),
    passwordHash: text("password_hash").notNull(),
    status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
    securityRevision: integer("security_revision").notNull().default(1),
    sessionEpoch: integer("session_epoch").notNull().default(1),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    passwordChangedAt: timestamp("password_changed_at")
});
const accountIdRef = (): AnySQLiteColumn => loginUsers.accountId;

// verified_emails -------------------------------------------------------------
export const verifiedEmails = sqliteTable("verified_emails", {
    emailKey: text("email_key").primaryKey(),
    deliveryEmail: text("delivery_email").notNull(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    claimGeneration: integer("claim_generation").notNull().default(1),
    verifiedAt: timestamp("verified_at").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [uniqueIndex("verified_emails_one_primary_idx").on(t.accountId).where(sql`is_primary = 1`)]);

// account_profiles ------------------------------------------------------------
export const accountProfiles = sqliteTable("account_profiles", {
    uid: integer("uid").primaryKey(),
    accountId: text("account_id").notNull().unique().references(accountIdRef, cascade),
    username: text("username").notNull().unique().references((): AnySQLiteColumn => loginUsers.username, { onUpdate: "cascade", onDelete: "cascade" }),
    email: text("email").notNull(),
    emailKey: text("email_key").notNull().references(() => verifiedEmails.emailKey, { onUpdate: "cascade" }),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    nickname: text("nickname").notNull(),
    birthDate: text("birth_date").notNull(),
    gender: text("gender", { enum: ["male", "female", "prefer-not-to-say"] }).notNull(),
    description: text("description"),
    avatarKey: text("avatar_key"),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
});

// account_email_preferences ---------------------------------------------------
export const accountEmailPreferences = sqliteTable("account_email_preferences", {
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    emailKey: text("email_key").notNull().references(() => verifiedEmails.emailKey, { onDelete: "cascade", onUpdate: "cascade" }),
    useForAccountVerification: integer("use_for_account_verification", { mode: "boolean" }).notNull().default(true),
    verificationState: text("verification_state", { enum: ["inactive", "pending_enable", "enabled", "pending_disable"] }).notNull().default("inactive"),
    enableEffectiveAt: timestamp("enable_effective_at"),
    disableEffectiveAt: timestamp("disable_effective_at"),
    receiveSecurityNotifications: integer("receive_security_notifications", { mode: "boolean" }).notNull().default(false),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
}, t => [primaryKey({ columns: [t.accountId, t.emailKey] })]);

// login_sessions --------------------------------------------------------------
export const loginSessions = sqliteTable("login_sessions", {
    tokenHash: text("token_hash").primaryKey(),
    sessionId: text("session_id").notNull().unique().default(sql`(lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',1+(random() & 3),1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6))))`),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    securityRevision: integer("security_revision").notNull(),
    sessionEpoch: integer("session_epoch").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    userAgent: text("user_agent"),
    deviceName: text("device_name"),
    expiresAt: timestamp("expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
    securityVerifiedAt: timestamp("security_verified_at")
}, t => [index("login_sessions_account_idx").on(t.accountId), index("login_sessions_expires_at_idx").on(t.expiresAt)]);
const sessionHashRef = (): AnySQLiteColumn => loginSessions.tokenHash;

// login_session_handoffs ------------------------------------------------------
export const loginSessionHandoffs = sqliteTable("login_session_handoffs", {
    handoffTokenHash: text("handoff_token_hash").primaryKey(),
    sessionTokenHash: text("session_token_hash").notNull().references(sessionHashRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull(),
    consumedAt: timestamp("consumed_at")
});

// registration_email_challenges -----------------------------------------------
export const registrationEmailChallenges = sqliteTable("registration_email_challenges", {
    emailKey: text("email_key").primaryKey(),
    deliveryEmail: text("delivery_email").notNull(),
    codeHash: text("code_hash").notNull(),
    generation: integer("generation").notNull().default(1),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull(),
    consumedAt: timestamp("consumed_at")
});

// registration_email_send_events ----------------------------------------------
export const registrationEmailSendEvents = sqliteTable("registration_email_send_events", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    emailKey: text("email_key").notNull(),
    ipHash: text("ip_hash").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [index("registration_email_send_events_email_created_idx").on(t.emailKey, t.createdAt), index("registration_email_send_events_ip_created_idx").on(t.ipHash, t.createdAt)]);

// registration_email_tickets --------------------------------------------------
export const registrationEmailTickets = sqliteTable("registration_email_tickets", {
    tokenHash: text("token_hash").primaryKey(),
    emailKey: text("email_key").notNull(),
    deliveryEmail: text("delivery_email").notNull(),
    challengeGeneration: integer("challenge_generation").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull(),
    consumedAt: timestamp("consumed_at")
}, t => [index("registration_email_tickets_email_created_idx").on(t.emailKey, t.createdAt)]);

// login_failure_events (login rate limiting) ----------------------------------
export const loginFailureEvents = sqliteTable("login_failure_events", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    subjectHash: text("subject_hash").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [index("login_failure_events_subject_created_idx").on(t.subjectHash, t.createdAt)]);

// account_password_verify_attempts --------------------------------------------
export const accountPasswordVerifyAttempts = sqliteTable("account_password_verify_attempts", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    failures: integer("failures").notNull().default(0),
    windowStartedAt: timestamp("window_started_at").notNull()
});

// account_password_verification_tickets ---------------------------------------
export const accountPasswordVerificationTickets = sqliteTable("account_password_verification_tickets", {
    tokenHash: text("token_hash").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    sessionTokenHash: text("session_token_hash").notNull().references(sessionHashRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull(),
    consumedAt: timestamp("consumed_at")
}, t => [index("account_password_verification_tickets_session_idx").on(t.sessionTokenHash)]);

// account_totp ----------------------------------------------------------------
export const accountTotp = sqliteTable("account_totp", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    secretCiphertext: text("secret_ciphertext").notNull(),
    secretIv: text("secret_iv").notNull(),
    secretTag: text("secret_tag").notNull(),
    enabledAt: timestamp("enabled_at"),
    setupExpiresAt: timestamp("setup_expires_at"),
    setupAttempts: integer("setup_attempts").notNull().default(0),
    managementFailedAttempts: integer("management_failed_attempts").notNull().default(0),
    managementFailureWindowStartedAt: timestamp("management_failure_window_started_at"),
    lastUsedStep: integer("last_used_step"),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
});

// account_recovery_code_sets --------------------------------------------------
export const accountRecoveryCodeSets = sqliteTable("account_recovery_code_sets", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    enabledAt: timestamp("enabled_at"),
    disabledAt: timestamp("disabled_at"),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
});

// account_two_step_settings ---------------------------------------------------
export const accountTwoStepSettings = sqliteTable("account_two_step_settings", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    enabledAt: timestamp("enabled_at"),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
});

// account_recovery_codes ------------------------------------------------------
export const accountRecoveryCodes = sqliteTable("account_recovery_codes", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    codeHash: text("code_hash").notNull(),
    codeCiphertext: text("code_ciphertext").notNull(),
    codeIv: text("code_iv").notNull(),
    codeTag: text("code_tag").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    usedAt: timestamp("used_at")
}, t => [uniqueIndex("account_recovery_codes_account_code_uq").on(t.accountId, t.codeHash), index("account_recovery_codes_status_idx").on(t.accountId, t.usedAt)]);

// account_recovery_action_otps ------------------------------------------------
export const accountRecoveryActionOtps = sqliteTable("account_recovery_action_otps", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    sessionTokenHash: text("session_token_hash").notNull().references(sessionHashRef, cascade),
    action: text("action", { enum: ["generate", "disable", "two_step_enable", "two_step_disable"] }).notNull(),
    method: text("method", { enum: ["email", "phone"] }).notNull(),
    destination: text("destination").notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull(),
    consumedAt: timestamp("consumed_at")
});

// account_recovery_action_send_events -----------------------------------------
export const accountRecoveryActionSendEvents = sqliteTable("account_recovery_action_send_events", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    targetHash: text("target_hash").notNull(),
    ipHash: text("ip_hash").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [
    index("account_recovery_action_send_account_idx").on(t.accountId, t.createdAt),
    index("account_recovery_action_send_target_idx").on(t.targetHash, t.createdAt),
    index("account_recovery_action_send_ip_idx").on(t.ipHash, t.createdAt)
]);

// login_totp_challenges -------------------------------------------------------
export const loginTotpChallenges = sqliteTable("login_totp_challenges", {
    tokenHash: text("token_hash").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    attempts: integer("attempts").notNull().default(0),
    selectedMethod: text("selected_method", { enum: ["authenticator", "recovery", "email", "phone", "passkey"] }),
    selectedDestinationHash: text("selected_destination_hash"),
    codeHash: text("code_hash"),
    codeExpiresAt: timestamp("code_expires_at"),
    webauthnChallenge: text("webauthn_challenge"),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    lastAttemptAt: timestamp("last_attempt_at"),
    expiresAt: timestamp("expires_at").notNull()
}, t => [index("login_totp_challenges_expires_idx").on(t.expiresAt), index("login_totp_challenges_failure_window_idx").on(t.accountId, t.lastAttemptAt)]);

// login_mfa_send_events -------------------------------------------------------
export const loginMfaSendEvents = sqliteTable("login_mfa_send_events", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    destinationHash: text("destination_hash").notNull(),
    ipHash: text("ip_hash").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [
    index("login_mfa_send_account_idx").on(t.accountId, t.createdAt),
    index("login_mfa_send_destination_idx").on(t.destinationHash, t.createdAt),
    index("login_mfa_send_ip_idx").on(t.ipHash, t.createdAt)
]);

// account_phone_numbers -------------------------------------------------------
export const accountPhoneNumbers = sqliteTable("account_phone_numbers", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    phoneNumber: text("phone_number").notNull().unique(),
    verifiedAt: timestamp("verified_at").notNull().default(nowDefault())
});

// account_phone_pending_otps --------------------------------------------------
export const accountPhonePendingOtps = sqliteTable("account_phone_pending_otps", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    phoneNumber: text("phone_number").notNull(),
    sessionTokenHash: text("session_token_hash").notNull().references(sessionHashRef, cascade),
    userid: text("userid").notNull().unique(),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [index("account_phone_pending_expires_idx").on(t.expiresAt)]);

// account_phone_send_reservations ---------------------------------------------
export const accountPhoneSendReservations = sqliteTable("account_phone_send_reservations", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    sessionTokenHash: text("session_token_hash").notNull().references(sessionHashRef, cascade),
    challengeId: text("challenge_id").notNull().unique(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
});

// account_phone_send_events ---------------------------------------------------
export const accountPhoneSendEvents = sqliteTable("account_phone_send_events", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountId: text("account_id").notNull(),
    phoneHash: text("phone_hash").notNull(),
    ipHash: text("ip_hash").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [
    index("account_phone_send_account_idx").on(t.accountId, t.createdAt),
    index("account_phone_send_phone_idx").on(t.phoneHash, t.createdAt),
    index("account_phone_send_ip_idx").on(t.ipHash, t.createdAt)
]);

// account_webauthn_users ------------------------------------------------------
export const accountWebauthnUsers = sqliteTable("account_webauthn_users", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    userId: text("user_id").notNull().unique(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
});

// account_passkeys ------------------------------------------------------------
export const accountPasskeys = sqliteTable("account_passkeys", {
    credentialId: text("credential_id").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    publicKey: blob("public_key", { mode: "buffer" }).notNull(),
    counter: integer("counter").notNull().default(0),
    transports: text("transports", { mode: "json" }).$type<string[]>().notNull().default([]),
    deviceType: text("device_type", { enum: ["singleDevice", "multiDevice"] }).notNull(),
    backedUp: integer("backed_up", { mode: "boolean" }).notNull().default(false),
    displayName: text("display_name").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [index("account_passkeys_account_created_idx").on(t.accountId, t.createdAt)]);

// account_passkey_registration_challenges -------------------------------------
export const accountPasskeyRegistrationChallenges = sqliteTable("account_passkey_registration_challenges", {
    challenge: text("challenge").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    sessionTokenHash: text("session_token_hash").notNull().references(sessionHashRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull()
}, t => [index("account_passkey_challenges_expires_idx").on(t.expiresAt), index("account_passkey_challenges_session_idx").on(t.accountId, t.sessionTokenHash, t.createdAt)]);

// account_passkey_authentication_challenges -----------------------------------
export const accountPasskeyAuthenticationChallenges = sqliteTable("account_passkey_authentication_challenges", {
    challenge: text("challenge").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    sessionTokenHash: text("session_token_hash").notNull().references(sessionHashRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull()
}, t => [index("account_passkey_auth_challenges_expires_idx").on(t.expiresAt), index("account_passkey_auth_challenges_session_idx").on(t.accountId, t.sessionTokenHash, t.createdAt)]);

// community_sso_codes ---------------------------------------------------------
export const communitySsoCodes = sqliteTable("community_sso_codes", {
    codeHash: text("code_hash").primaryKey(),
    stateHash: text("state_hash").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    clientId: text("client_id", { enum: ["wkjasdka-community", "wkjasdka-community-connect"] }).notNull(),
    redirectUri: text("redirect_uri").notNull(),
    sourceSessionHash: text("source_session_hash").notNull().references(sessionHashRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull(),
    consumedAt: timestamp("consumed_at")
}, t => [index("community_sso_codes_expires_at_idx").on(t.expiresAt)]);

// community_sessions ----------------------------------------------------------
export const communitySessions = sqliteTable("community_sessions", {
    tokenHash: text("token_hash").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    sourceSessionHash: text("source_session_hash").notNull().references(sessionHashRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull()
}, t => [index("community_sessions_expires_at_idx").on(t.expiresAt), index("community_sessions_source_idx").on(t.sourceSessionHash)]);

// community_account_links -----------------------------------------------------
export const communityAccountLinks = sqliteTable("community_account_links", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    linkedAt: timestamp("linked_at").notNull().default(nowDefault()),
    linkMethod: text("link_method", { enum: ["legacy_session", "explicit_confirmation"] }).notNull(),
    selectedProfileFields: text("selected_profile_fields", { mode: "json" }).$type<string[]>().notNull().default([]),
    initialProfileSyncedAt: timestamp("initial_profile_synced_at"),
    manualProfileSyncedAt: timestamp("manual_profile_synced_at"),
    lastManualProfileFields: text("last_manual_profile_fields", { mode: "json" }).$type<string[]>().notNull().default([])
});

// community_profiles ----------------------------------------------------------
export const communityProfiles = sqliteTable("community_profiles", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    communityUsername: text("community_username").notNull(),
    uid: integer("uid").notNull(),
    nickname: text("nickname"),
    gender: text("gender"),
    birthDate: text("birth_date"),
    description: text("description"),
    avatarKey: text("avatar_key"),
    phoneNumber: text("phone_number"),
    email: text("email"),
    preferredLocale: text("preferred_locale"),
    appearancePreference: text("appearance_preference"),
    displayFormat: text("display_format", { mode: "json" }).$type<Record<string, string>>(),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault()),
    // identityName(handle).key; nullable in SQLite because it was added by ALTER
    // TABLE (migration 0004); every insert writes it.
    communityUsernameKey: text("community_username_key")
}, t => [
    uniqueIndex("community_profiles_community_username_idx").on(t.communityUsername),
    uniqueIndex("community_profiles_uid_idx").on(t.uid),
    uniqueIndex("community_profiles_community_username_key_idx").on(t.communityUsernameKey)
]);

// community_sponsor_badges ----------------------------------------------------
export const communitySponsorBadges = sqliteTable("community_sponsor_badges", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    awardedAt: timestamp("awarded_at").notNull().default(nowDefault()),
    awardSource: text("award_source", { enum: ["self_reported"] }).notNull().default("self_reported")
});

export const communitySponsorClaimTickets = sqliteTable("community_sponsor_claim_tickets", {
    ticketHash: text("ticket_hash").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    sourceSessionHash: text("source_session_hash").notNull().references(sessionHashRef, cascade),
    stateHash: text("state_hash").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull(),
    consumedAt: timestamp("consumed_at")
}, t => [index("community_sponsor_claim_tickets_expires_idx").on(t.expiresAt)]);

// account_language_preferences ------------------------------------------------
export const accountLanguagePreferences = sqliteTable("account_language_preferences", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    primaryLocale: text("primary_locale", { enum: ["en", "zh-CN", "ru", "de", "fr", "zh-HK", "zh-TW", "zh-MO"] }).notNull(),
    additionalLocales: text("additional_locales", { mode: "json" }).$type<string[]>().notNull().default([]),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
});

// account_appearance_preferences ----------------------------------------------
export const accountAppearancePreferences = sqliteTable("account_appearance_preferences", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    appearancePreference: text("appearance_preference", { enum: ["dark", "light", "system"] }).notNull().default("system"),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
});

// account_display_format_preferences ------------------------------------------
export const accountDisplayFormatPreferences = sqliteTable("account_display_format_preferences", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    displayFormat: text("display_format", { mode: "json" }).$type<Record<string, string>>().notNull(),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
});

// community_posts / comments / reactions / bookmarks / views ------------------
// (migration 0004, item 4). Render keyed these by username; here they reference
// account_id so a rename keeps the row on the same account.
export const communityPosts = sqliteTable("community_posts", {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    content: text("content").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    isHidden: integer("is_hidden", { mode: "boolean" }).notNull().default(false)
}, t => [
    index("community_posts_feed_idx").on(t.isHidden, desc(t.createdAt), desc(t.id)),
    index("community_posts_account_idx").on(t.accountId, desc(t.createdAt))
]);

export const communityPostComments = sqliteTable("community_post_comments", {
    id: text("id").primaryKey(),
    postId: text("post_id").notNull().references(() => communityPosts.id, cascade),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    content: text("content").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [
    index("community_post_comments_post_idx").on(t.postId, desc(t.createdAt), desc(t.id)),
    index("community_post_comments_account_idx").on(t.accountId, t.createdAt)
]);

export const communityPostReactions = sqliteTable("community_post_reactions", {
    postId: text("post_id").notNull().references(() => communityPosts.id, cascade),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    reaction: text("reaction", { enum: ["like", "dislike"] }).notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
}, t => [
    primaryKey({ columns: [t.postId, t.accountId] }),
    index("community_post_reactions_count_idx").on(t.postId, t.reaction)
]);

export const communityPostBookmarks = sqliteTable("community_post_bookmarks", {
    postId: text("post_id").notNull().references(() => communityPosts.id, cascade),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [primaryKey({ columns: [t.postId, t.accountId] })]);

export const communityPostViews = sqliteTable("community_post_views", {
    postId: text("post_id").notNull().references(() => communityPosts.id, cascade),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [primaryKey({ columns: [t.postId, t.accountId] })]);

// community_friend_requests ---------------------------------------------------
// Unordered pair with account_a < account_b (BINARY collation). Written by
// item 5; read by the feed/detail for friendRequestStatus.
export const communityFriendRequests = sqliteTable("community_friend_requests", {
    id: text("id").primaryKey(),
    accountA: text("account_a").notNull().references(accountIdRef, cascade),
    accountB: text("account_b").notNull().references(accountIdRef, cascade),
    requesterAccountId: text("requester_account_id").notNull().references(accountIdRef, cascade),
    status: text("status", { enum: ["pending", "accepted", "declined"] }).notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
}, t => [
    uniqueIndex("community_friend_requests_a_b_idx").on(t.accountA, t.accountB),
    index("community_friend_requests_b_idx").on(t.accountB, t.status),
    index("community_friend_requests_requester_idx").on(t.requesterAccountId, t.status)
]);

// Web Push subscriptions (0005, migration item 7). Endpoint is the key, like
// Render's ON CONFLICT (endpoint) upsert; the owner is an account id.
export const communityPushSubscriptions = sqliteTable("community_push_subscriptions", {
    endpoint: text("endpoint").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
}, t => [
    index("community_push_subscriptions_account_idx").on(t.accountId, t.updatedAt)
]);

// account_email_unverified_addresses (migration 0006) --------------------------
export const accountEmailUnverifiedAddresses = sqliteTable("account_email_unverified_addresses", {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    email: text("email").notNull(),
    emailKey: text("email_key").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [
    unique("account_email_unverified_account_email").on(t.accountId, t.emailKey),
    index("account_email_unverified_account_created_idx").on(t.accountId, t.createdAt),
    index("account_email_unverified_key_idx").on(t.emailKey)
]);

// account_email_pending_otps (migration 0006) ---------------------------------
export const accountEmailPendingOtps = sqliteTable("account_email_pending_otps", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    email: text("email").notNull(),
    emailKey: text("email_key").notNull(),
    sessionTokenHash: text("session_token_hash").notNull().references(sessionHashRef, cascade),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull()
}, t => [index("account_email_pending_session_idx").on(t.sessionTokenHash)]);

// account_email_preference_pending_otps (migration 0006) ----------------------
export const accountEmailPreferencePendingOtps = sqliteTable("account_email_preference_pending_otps", {
    accountId: text("account_id").primaryKey().references(accountIdRef, cascade),
    email: text("email").notNull(),
    emailKey: text("email_key").notNull(),
    deliveryEmail: text("delivery_email").notNull(),
    deliveryEmailKey: text("delivery_email_key").notNull(),
    action: text("action", { enum: ["enable", "disable", "cancel_disable"] }).notNull(),
    sessionTokenHash: text("session_token_hash").notNull().references(sessionHashRef, cascade),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull()
}, t => [index("account_email_pref_pending_session_idx").on(t.sessionTokenHash)]);

// account_email_send_events (migration 0006) ----------------------------------
export const accountEmailSendEvents = sqliteTable("account_email_send_events", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    emailHash: text("email_hash").notNull(),
    ipHash: text("ip_hash").notNull(),
    createdAt: timestamp("created_at").notNull().default(nowDefault())
}, t => [
    index("account_email_send_account_created_idx").on(t.accountId, t.createdAt),
    index("account_email_send_email_created_idx").on(t.emailHash, t.createdAt),
    index("account_email_send_ip_created_idx").on(t.ipHash, t.createdAt)
]);

// account_language_sync_codes / _sessions (migration 0006) --------------------
export const accountLanguageSyncCodes = sqliteTable("account_language_sync_codes", {
    codeHash: text("code_hash").primaryKey(),
    stateHash: text("state_hash").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    sourceSessionHash: text("source_session_hash").notNull().references(sessionHashRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull(),
    consumedAt: timestamp("consumed_at")
}, t => [index("account_language_sync_codes_expires_at_idx").on(t.expiresAt)]);

export const accountLanguageSyncSessions = sqliteTable("account_language_sync_sessions", {
    tokenHash: text("token_hash").primaryKey(),
    accountId: text("account_id").notNull().references(accountIdRef, cascade),
    sourceSessionHash: text("source_session_hash").notNull().references(sessionHashRef, cascade),
    createdAt: timestamp("created_at").notNull().default(nowDefault()),
    expiresAt: timestamp("expires_at").notNull(),
    revokedAt: timestamp("revoked_at")
}, t => [index("account_language_sync_sessions_source_idx").on(t.sourceSessionHash)]);

// schema_meta / _txn_guard ----------------------------------------------------
export const schemaMeta = sqliteTable("schema_meta", {
    id: integer("id").primaryKey(),
    schemaVersion: integer("schema_version").notNull(),
    identityKeyVersion: text("identity_key_version").notNull(),
    updatedAt: timestamp("updated_at").notNull().default(nowDefault())
});

export const txnGuard = sqliteTable("_txn_guard", {
    id: integer("id").primaryKey(),
    ok: integer("ok").notNull()
});

export const schema = {
    loginUsers, verifiedEmails, accountProfiles, accountEmailPreferences, loginSessions, loginSessionHandoffs,
    registrationEmailChallenges, registrationEmailSendEvents, registrationEmailTickets, loginFailureEvents,
    accountPasswordVerifyAttempts, accountPasswordVerificationTickets, accountTotp, accountRecoveryCodeSets,
    accountTwoStepSettings, accountRecoveryCodes, accountRecoveryActionOtps, accountRecoveryActionSendEvents,
    loginTotpChallenges, loginMfaSendEvents, accountPhoneNumbers, accountPhonePendingOtps,
    accountPhoneSendReservations, accountPhoneSendEvents, accountWebauthnUsers, accountPasskeys,
    accountPasskeyRegistrationChallenges, accountPasskeyAuthenticationChallenges,
    communitySsoCodes, communitySessions, communityAccountLinks, communityProfiles,
    accountLanguagePreferences, accountAppearancePreferences, accountDisplayFormatPreferences,
    communitySponsorBadges, communitySponsorClaimTickets,
    communityPosts, communityPostComments, communityPostReactions, communityPostBookmarks,
    communityPostViews, communityFriendRequests, communityPushSubscriptions,
    accountEmailUnverifiedAddresses, accountEmailPendingOtps, accountEmailPreferencePendingOtps,
    accountEmailSendEvents, accountLanguageSyncCodes, accountLanguageSyncSessions,
    schemaMeta, txnGuard
};
