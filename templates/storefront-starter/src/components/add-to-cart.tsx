'use client';

import { useActionState, useState } from 'react';
import { type AddState, addToCart } from '../app/actions/cart.ts';
import { copy } from '../copy/shop.ts';

export function AddToCart({
  variantId,
  soldOut,
  unavailableReason,
}: {
  variantId: string;
  soldOut: boolean;
  unavailableReason: string | null;
}) {
  const [state, action, pending] = useActionState<AddState, FormData>(addToCart, {
    status: 'idle',
    message: '',
  });
  const [quantity, setQuantity] = useState('1');
  const blocked = soldOut || unavailableReason !== null || variantId === '';
  const reason = soldOut ? copy.soldOut : (unavailableReason ?? copy.noSuchVariant);
  return (
    <form action={action} className="add-to-cart">
      <input type="hidden" name="variant_id" value={variantId} />
      <label htmlFor="quantity">{copy.quantity}</label>
      <div className="quantity-row">
        <button
          type="button"
          onClick={() => setQuantity(String(Math.max(1, Number(quantity) - 1 || 1)))}
          aria-label={copy.decrease}
        >
          -
        </button>
        <input
          id="quantity"
          name="quantity"
          type="number"
          inputMode="numeric"
          min={1}
          max={100000}
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
        />
        <button
          type="button"
          onClick={() => setQuantity(String(Math.min(100000, Number(quantity) + 1 || 1)))}
          aria-label={copy.increase}
        >
          +
        </button>
      </div>
      <button
        type="submit"
        className="button"
        aria-disabled={blocked || pending || undefined}
        onClick={(event) => {
          if (blocked) event.preventDefault();
        }}
      >
        {soldOut ? copy.soldOut : copy.addToCart}
      </button>
      <p role="status">{blocked ? reason : state.message}</p>
      {state.status === 'added' ? <a href="/cart">{copy.viewCart}</a> : null}
      <noscript>
        <p>{copy.noScriptNote}</p>
      </noscript>
    </form>
  );
}
