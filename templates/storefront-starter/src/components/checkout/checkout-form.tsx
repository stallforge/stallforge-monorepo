'use client';

import { useActionState, useEffect, useRef, useState, useTransition } from 'react';
import {
  type AddressState,
  chooseShipping,
  finishPayment,
  type PlaceState,
  placeOrder,
  type ShippingState,
  saveAddresses,
} from '../../app/actions/checkout.ts';
import { copy } from '../../copy/checkout.ts';
import type { CartView } from '../../lib/cart.ts';
import type { Policy } from '../../lib/consent.ts';
import { formatMinor } from '../../lib/money.ts';
import { adapterFor } from '../../payment/index.ts';
import { ErrorSummary } from './error-summary.tsx';
import { PaymentSection } from './payment-section.tsx';
import { Summary } from './summary.tsx';

export type ShippingOption = {
  rate_id: string;
  amount: string;
  currency: string;
  label: string | null;
};

export type CheckoutFormProps = {
  cart: CartView;
  policy: Policy;
  originsOk: boolean;
  scriptOrigins: string[];
  frameOrigins: string[];
  provider: string;
  shippingOptions: ShippingOption[] | null;
  shippingFailed: boolean;
  nonce: string;
  attemptKey: string;
  declined: boolean;
};

const ADDRESS_AUTOCOMPLETE: Record<string, string> = {
  first_name: 'given-name',
  last_name: 'family-name',
  company: 'organization',
  line1: 'address-line1',
  line2: 'address-line2',
  city: 'address-level2',
  region: 'address-level1',
  postal_code: 'postal-code',
  country: 'country',
  phone: 'tel',
};

const ADDRESS_FIELDS = [
  'first_name',
  'last_name',
  'company',
  'line1',
  'line2',
  'city',
  'region',
  'postal_code',
  'country',
  'phone',
] as const;

const LABELS: Record<(typeof ADDRESS_FIELDS)[number], string> = {
  first_name: copy.firstName,
  last_name: copy.lastName,
  company: copy.company,
  line1: copy.line1,
  line2: copy.line2,
  city: copy.city,
  region: copy.region,
  postal_code: copy.postalCode,
  country: copy.country,
  phone: copy.phone,
};

function addressDefaults(address: CartView['shipping_address']): Record<string, string> {
  if (address === null) return {};
  return {
    first_name: address.first_name,
    last_name: address.last_name,
    company: address.company ?? '',
    line1: address.line1,
    line2: address.line2 ?? '',
    city: address.city,
    region: address.region ?? '',
    postal_code: address.postal_code,
    country: address.country,
    phone: address.phone ?? '',
  };
}

export function CheckoutForm(props: CheckoutFormProps) {
  const [cart, setCart] = useState(props.cart);
  const [state, action, pending] = useActionState<PlaceState, FormData>(placeOrder, { status: 'idle' });
  const [addressState, addressAction, addressPending] = useActionState<AddressState, FormData>(saveAddresses, {
    status: 'idle',
  });
  const [shippingState, shippingAction, shippingPending] = useActionState<ShippingState, FormData>(chooseShipping, {
    status: 'idle',
  });
  const [busyReason, setBusyReason] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [billingSame, setBillingSame] = useState(true);
  const [paying, startPaying] = useTransition();
  const inFlight = useRef(false);
  const adapter = adapterFor(props.provider);
  const updating = busyReason !== null || addressPending || shippingPending;
  const blockedReason = !props.originsOk
    ? copy.paymentOptionsError
    : updating
      ? copy.updating
      : accepted
        ? null
        : copy.acceptTerms;

  useEffect(() => {
    if (addressState.status !== 'ok') return;
    setCart(addressState.cart);
    setBusyReason(null);
    setAnnounce(copy.totalNow(formatMinor(addressState.cart.total, addressState.cart.currency)));
  }, [addressState]);

  useEffect(() => {
    if (shippingState.status !== 'ok') return;
    setCart(shippingState.cart);
    setBusyReason(null);
    setAnnounce(copy.totalNow(formatMinor(shippingState.cart.total, shippingState.cart.currency)));
  }, [shippingState]);

  const shippingDefaults = addressDefaults(cart.shipping_address);
  const billingDefaults = addressDefaults(cart.billing_address);

  return (
    <div className="checkout">
      <div>
        <h1>{copy.heading}</h1>
        <ErrorSummary state={state} />
        <form
          className="checkout-form"
          action={action}
          onSubmit={(event) => {
            if (inFlight.current || blockedReason !== null) {
              event.preventDefault();
              setAnnounce(blockedReason ?? '');
              return;
            }
            inFlight.current = true;
          }}
          onInvalid={() => {
            inFlight.current = false;
          }}
          noValidate
        >
          <input type="hidden" name="attempt_key" value={props.attemptKey} />
          <input type="hidden" name="policy_version" value={props.policy.policy_version} />

          <section aria-labelledby="contact">
            <h2 id="contact">{copy.contact}</h2>
            <label htmlFor="email">
              {copy.email}
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                defaultValue={cart.email ?? ''}
                required
              />
            </label>
            <p>
              <a href="/account/sign-in">{copy.signIn}</a>
            </p>
          </section>

          <section aria-labelledby="address">
            <h2 id="address">{copy.deliveryAddress}</h2>
            {ADDRESS_FIELDS.map((name) => (
              <label key={`shipping_${name}`} htmlFor={`shipping_${name}`}>
                {LABELS[name]}
                <input
                  id={`shipping_${name}`}
                  name={`shipping_${name}`}
                  autoComplete={ADDRESS_AUTOCOMPLETE[name]}
                  defaultValue={shippingDefaults[name] ?? ''}
                />
              </label>
            ))}
            <label className="choice" htmlFor="billing_same">
              <input
                id="billing_same"
                name="billing_same"
                type="checkbox"
                checked={billingSame}
                onChange={(event) => setBillingSame(event.target.checked)}
              />
              {copy.billingSame}
            </label>
            {!billingSame ? (
              <>
                <h3>{copy.billingAddress}</h3>
                {ADDRESS_FIELDS.map((name) => (
                  <label key={`billing_${name}`} htmlFor={`billing_${name}`}>
                    {LABELS[name]}
                    <input
                      id={`billing_${name}`}
                      name={`billing_${name}`}
                      autoComplete={ADDRESS_AUTOCOMPLETE[name]}
                      defaultValue={billingDefaults[name] ?? ''}
                    />
                  </label>
                ))}
              </>
            ) : null}
            <button
              type="submit"
              className="button-secondary"
              formAction={(formData) => {
                setBusyReason(copy.updating);
                addressAction(formData);
              }}
            >
              Save address
            </button>
          </section>

          <section aria-labelledby="method">
            <h2 id="method">{copy.deliveryMethod}</h2>
            {props.shippingFailed ? <p role="alert">{copy.shippingRetry}</p> : null}
            {props.shippingOptions === null || props.shippingOptions.length === 0 ? (
              <p>{copy.calculatedAtCheckout}</p>
            ) : (
              props.shippingOptions.map((option) => (
                <label key={option.rate_id} className="choice" htmlFor={`ship_${option.rate_id}`}>
                  <input
                    id={`ship_${option.rate_id}`}
                    type="radio"
                    name="shipping_option"
                    value={option.rate_id}
                    defaultChecked={cart.shipping_option_id === option.rate_id}
                    onChange={async (event) => {
                      if (!event.target.checked) return;
                      setBusyReason(copy.updating);
                      const data = new FormData();
                      data.set('shipping_option', option.rate_id);
                      await shippingAction(data);
                    }}
                  />
                  <span>
                    {option.label ?? option.rate_id} — {formatMinor(option.amount, option.currency)}
                  </span>
                </label>
              ))
            )}
          </section>

          <PaymentSection
            state={state}
            adapter={adapter}
            originsOk={props.originsOk}
            scriptOrigins={props.scriptOrigins}
            nonce={props.nonce}
            declined={props.declined}
            onProof={(proof) =>
              startPaying(async () => {
                const outcome = await finishPayment(proof);
                inFlight.current = false;
                if (outcome.kind === 'declined') setAnnounce(copy.declined);
                else if (outcome.kind === 'pending' && outcome.redirectUrl) {
                  window.location.assign(outcome.redirectUrl);
                } else if (outcome.kind === 'pending') {
                  window.location.assign('/checkout/return');
                } else if (outcome.kind !== 'placed') {
                  setAnnounce(copy.paymentError(outcome.kind));
                }
              })
            }
            onError={(code) => setAnnounce(copy.paymentError(code))}
          />

          <section aria-labelledby="review">
            <h2 id="review">{copy.review}</h2>
            {state.status === 'error' && state.outcome.kind === 'policy_changed' ? (
              <p role="status">{copy.changedTerms}</p>
            ) : null}
            <label className="choice" htmlFor="terms">
              <input
                id="terms"
                type="checkbox"
                name="terms"
                defaultChecked={false}
                onChange={(event) => setAccepted(event.target.checked)}
              />
              <span>
                {copy.termsLead}
                <a href={props.policy.terms_url} target="_blank" rel="noopener noreferrer">
                  {copy.termsLink}
                  <span className="visually-hidden"> {copy.opensNewTab}</span>
                </a>
                {copy.termsAnd}
                <a href={props.policy.privacy_url} target="_blank" rel="noopener noreferrer">
                  {copy.privacyLink}
                  <span className="visually-hidden"> {copy.opensNewTab}</span>
                </a>
                .
              </span>
            </label>
            {props.policy.marketing_offered ? (
              <label className="choice" htmlFor="marketing">
                <input id="marketing" type="checkbox" name="marketing" defaultChecked={false} />
                {copy.marketingLabel}
              </label>
            ) : null}
            <button
              type="submit"
              className="button"
              aria-disabled={pending || paying || blockedReason !== null}
              onClick={(event) => {
                if (pending || paying || blockedReason !== null) {
                  event.preventDefault();
                  setAnnounce(blockedReason ?? '');
                }
              }}
            >
              {pending ? copy.placing : copy.placeOrder}
            </button>
          </section>
          <p role="status">{announce}</p>
        </form>
      </div>
      <Summary cart={cart} busy={updating || pending} />
    </div>
  );
}
