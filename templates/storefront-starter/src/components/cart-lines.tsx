import { removeLineAction, setLineAction } from '../app/actions/cart.ts';
import { copy } from '../copy/cart.ts';
import type { CartView } from '../lib/cart.ts';
import { formatMinor } from '../lib/money.ts';

export function CartLines({ cart }: { cart: CartView }) {
  return (
    <ul className="cart-lines">
      {cart.lines.map((line) => (
        <li key={line.line_id}>
          <p>
            <strong>{line.title}</strong> <span>{line.sku}</span>
          </p>
          <p>{formatMinor(line.unit_price, cart.currency)}</p>
          <form action={setLineAction} className="quantity-form">
            <input type="hidden" name="variant_id" value={line.variant_id} />
            <label htmlFor={`q-${line.line_id}`}>{copy.quantityFor(line.title)}</label>
            <button
              type="submit"
              name="quantity"
              value={String(Math.max(0, line.quantity - 1))}
              aria-label={copy.decrease}
            >
              -
            </button>
            <input
              id={`q-${line.line_id}`}
              name="quantity"
              type="number"
              min={0}
              max={100000}
              defaultValue={line.quantity}
            />
            <button type="submit" name="quantity" value={String(line.quantity + 1)} aria-label={copy.increase}>
              +
            </button>
            <button type="submit" className="button-secondary">
              {copy.update}
            </button>
            <noscript>
              <p>{copy.noScriptStepper}</p>
            </noscript>
          </form>
          <p>{formatMinor(line.line_total, cart.currency)}</p>
          <form action={removeLineAction}>
            <input type="hidden" name="variant_id" value={line.variant_id} />
            <button type="submit" className="text-button">
              {copy.removeItem(line.title)}
            </button>
          </form>
        </li>
      ))}
    </ul>
  );
}
