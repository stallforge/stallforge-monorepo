// otpauth URI for authenticator apps (SHA-1, 6 digits, 30 second period).
export function buildOtpauthUri({ issuer, account, secretBase32 }) {
  const labelIssuer = encodeURIComponent(issuer);
  const labelAccount = encodeURIComponent(account);
  const query = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${labelIssuer}:${labelAccount}?${query.toString()}`;
}
