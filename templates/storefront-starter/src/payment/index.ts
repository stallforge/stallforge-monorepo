import type { ReactNode } from 'react';
import { manualAdapter } from './manual.tsx';
import { razorpayAdapter } from './razorpay.tsx';

export type AdapterProps = {
  client: Record<string, unknown> | null;
  scriptOrigins: string[];
  nonce: string;
  onProof(proof: { token?: string; provider_payload?: Record<string, string> }): void;
  onError(code: string): void;
};

export type Adapter = { provider: string; render(props: AdapterProps): ReactNode };

const ADAPTERS: Record<string, Adapter> = { manual: manualAdapter, razorpay: razorpayAdapter };

export function adapterFor(provider: string): { ok: true; value: Adapter } | { ok: false; error: 'not_supported' } {
  return Object.hasOwn(ADAPTERS, provider)
    ? { ok: true, value: ADAPTERS[provider] }
    : { ok: false, error: 'not_supported' };
}
