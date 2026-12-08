/** @type {import('next').NextConfig} */
export default {
  output: 'standalone',
  poweredByHeader: false,
  reactStrictMode: true,
  // Native <img> only: the image optimizer is not used, so it needs no allowed origin.
  images: { unoptimized: true },
};
