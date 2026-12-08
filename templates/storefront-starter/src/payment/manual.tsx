'use client';

import { useState } from 'react';
import { copy } from '../copy/checkout.ts';
import type { Adapter, AdapterProps } from './index.ts';

function Manual({ onProof }: AdapterProps) {
  const [token, setToken] = useState('');
  return (
    <div>
      <label htmlFor="manual-token">{copy.manualTokenLabel}</label>
      <input id="manual-token" value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" />
      <button
        type="button"
        className="button"
        onClick={() => {
          if (token.trim() !== '') onProof({ token: token.trim() });
        }}
      >
        {copy.confirmPayment}
      </button>
    </div>
  );
}

export const manualAdapter: Adapter = {
  provider: 'manual',
  render: (props) => <Manual {...props} />,
};
