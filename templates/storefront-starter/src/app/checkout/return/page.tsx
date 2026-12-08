import { ReturnRunner } from '../../../components/checkout/return-runner.tsx';
import { copy } from '../../../copy/order.ts';
import { checkStatus } from '../../actions/checkout.ts';

export const dynamic = 'force-dynamic';

export default function ReturnPage() {
  return (
    <>
      <h1>{copy.returnHeading}</h1>
      <p role="status">{copy.confirmingPayment}</p>
      <ReturnRunner />
      <form action={checkStatus}>
        <button type="submit" className="button-secondary">
          {copy.checkStatus}
        </button>
      </form>
      <noscript>
        <p>{copy.noScriptNote}</p>
      </noscript>
    </>
  );
}
