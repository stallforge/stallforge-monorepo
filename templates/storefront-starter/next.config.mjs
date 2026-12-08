/** @type {import('next').NextConfig} */
const siteHost = (() => {
  try {
    return new URL(process.env.STORE_SITE_URL ?? 'https://shop.example.test').host;
  } catch {
    return 'shop.example.test';
  }
})();

const noReferrer = [{ key: 'Referrer-Policy', value: 'no-referrer' }];

export default {
  output: 'standalone',
  poweredByHeader: false,
  reactStrictMode: true,
  // Native <img> only: the image optimizer is not used, so it needs no allowed origin.
  images: { unoptimized: true },
  experimental: {
    serverActions: {
      allowedOrigins: [siteHost],
    },
  },
  async headers() {
    return [
      { source: '/account/reset-password', headers: noReferrer },
      { source: '/account/verify-email', headers: noReferrer },
      { source: '/account/privacy/export', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
    ];
  },
};
