import { LookupForm } from '../../components/account/forms.tsx';
import { copy } from '../../copy/account.ts';

export const metadata = { title: copy.lookupTitle };
export default function OrderLookupPage() {
  return (
    <div className="account-page">
      <h1>{copy.lookupTitle}</h1>
      <LookupForm />
    </div>
  );
}
