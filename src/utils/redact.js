/**
 * Removes tokens from URLs before they leave the browser in an error report: password reset and
 * email verification links carry them, including when a link is itself URL-encoded inside another
 * parameter (?redirect=%2Freset-password%3Ftoken%3D…). The same rules as the API's logs
 * (server/src/lib/logger.ts, redactUrl).
 */
export const redactUrl = (url) =>
  typeof url !== 'string'
    ? url
    : url
        .replace(/([?&](?:token|key|secret|password)=)[^&#]*/gi, '$1[redacted]')
        .replace(/((?:%3F|%26)(?:token|key|secret|password)%3D)(?:(?!%26|%23)[^&#])*/gi, '$1[redacted]');
