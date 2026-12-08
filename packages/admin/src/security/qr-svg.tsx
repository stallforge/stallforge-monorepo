import { useEffect, useMemo } from 'react';
import { encode, toPath } from './qr.ts';

export type QrSvgProps = {
  text: string;
  title: string;
  description: string;
  size?: number;
  onUnavailable: () => void;
};

export default function QrSvg({ text, title, description, size = 192, onUnavailable }: QrSvgProps) {
  const drawn = useMemo(() => {
    try {
      return toPath(encode(text));
    } catch {
      return null;
    }
  }, [text]);
  useEffect(() => {
    if (drawn === null) onUnavailable();
  }, [drawn, onUnavailable]);
  if (drawn === null) return null;
  return (
    <svg
      role="img"
      aria-labelledby="qr-title qr-desc"
      width={size}
      height={size}
      viewBox={`0 0 ${drawn.viewBox} ${drawn.viewBox}`}
      shapeRendering="crispEdges"
    >
      <title id="qr-title">{title}</title>
      <desc id="qr-desc">{description}</desc>
      <rect width={drawn.viewBox} height={drawn.viewBox} fill="var(--ds-qr-light, #ffffff)" />
      <path d={drawn.d} fill="var(--ds-qr-dark, #000000)" />
    </svg>
  );
}
