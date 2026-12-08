/** @type {import('next').NextConfig} */
const siteHost = (() => {
  try {
    return new URL(process.env.STORE_SITE_URL ?? 'https://shop.example.test').host;
  } catch {
    return 'shop.example.test';
  }
})();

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
};
