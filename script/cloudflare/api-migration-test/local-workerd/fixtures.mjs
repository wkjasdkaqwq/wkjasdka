// Disposable, synthetic fixtures only. Never deploy or use real credentials.
export const LOGIN_PASSWORD = 'fictional-local-password-2026';
export const WRONG_PASSWORD = 'fictional-local-wrong-password';
export const LOGIN_SALT = '91'.repeat(16); // scrypt uses the hex TEXT as its salt
export const REGISTRATION_SECRET = 'fictional-local-only-hmac-secret-not-for-production';
export const REGISTRATION_CODE = 'A1B2C';
export const WRONG_CODE = 'Z9Z9Z';
export const REGISTRATION_EMAILS = Object.freeze({
    normal: 'registration-normal@example.test',
    limit: 'registration-limit@example.test',
    expired: 'registration-expired@example.test',
    guard: 'registration-guard@example.test'
});
export const CREATED = '2025-01-01T00:00:00.000Z';
export const FUTURE = '2099-01-01T00:00:00.000Z';
export const PAST = '2000-01-01T00:00:00.000Z';
