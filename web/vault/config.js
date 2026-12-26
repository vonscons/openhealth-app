export const LOCK_METHOD = "AES-256-GCM, with post-quantum ML-KEM-768 and ML-DSA-65.";
export const LOCK_PASSWORD = "The random password is stored only in this browser, encrypted under your passkey. The passkey may sync through your cloud account.";
export const PRIVACY = "Your fingerprint or face never leaves this device. The system may ask for the device password instead.";
export const SLOW_AFTER_S = 20;
/** True only when the page was opened from a home screen. installed.js finds it out before anything is drawn. */
export const INSTALLED = Boolean(globalThis.document?.documentElement?.classList.contains("installed"));
