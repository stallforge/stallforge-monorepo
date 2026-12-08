'use client';

import { useEffect, useRef } from 'react';
import { copy } from '../copy/checkout.ts';
import type { Adapter, AdapterProps } from './index.ts';

// The script URL below is not a CSP allow-list entry. The page loads it only when the payment-origins answer already declares its origin.
const SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';
type Checkout = { open(): void };
type CheckoutCtor = new (options: Record<string, unknown>) => Checkout;
const razorpayGlobal = () => (window as unknown as { Razorpay?: CheckoutCtor }).Razorpay;

function RazorpayUi({ client, scriptOrigins, nonce, onProof, onError }: AdapterProps) {
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || client === null) return;
    if (!scriptOrigins.includes(new URL(SCRIPT).origin)) {
      onError('origin_not_declared');
      return;
    }
    opened.current = true;
    const open = () => {
      const Ctor = razorpayGlobal();
      if (Ctor === undefined) {
        onError('script_missing');
        return;
      }
      new Ctor({
        key: String(client.key_id),
        order_id: String(client.order_id),
        currency: String(client.currency),
        amount: Number(client.amount),
        handler: (response: Record<string, unknown>) =>
          onProof({
            provider_payload: {
              razorpay_payment_id: String(response.razorpay_payment_id),
              razorpay_order_id: String(response.razorpay_order_id),
              razorpay_signature: String(response.razorpay_signature),
            },
          }),
        modal: {
          ondismiss: () => {
            opened.current = false;
          },
        },
      }).open();
    };
    if (razorpayGlobal() !== undefined) {
      open();
      return;
    }
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.nonce = nonce;
    script.async = true;
    script.onload = open;
    script.onerror = () => onError('script_blocked');
    document.head.append(script);
  }, [client, scriptOrigins, nonce, onProof, onError]);
  return <p>{copy.razorpayWaiting}</p>;
}

export const razorpayAdapter: Adapter = {
  provider: 'razorpay',
  render: (props) => <RazorpayUi {...props} />,
};
