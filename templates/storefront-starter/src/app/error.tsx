'use client';

import { COPY } from '../copy/common.ts';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <>
      <h1>{COPY.errorHeading}</h1>
      <p>{COPY.errorBody}</p>
      {error.digest ? (
        <p className="status-line">
          {COPY.reference} {error.digest}
        </p>
      ) : null}
      <p>
        <button className="button" type="button" onClick={() => reset()}>
          {COPY.tryAgain}
        </button>
      </p>
      <p>
        <a href="/contact">{COPY.contact}</a>
      </p>
    </>
  );
}
