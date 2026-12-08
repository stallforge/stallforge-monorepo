import { ForgotForm } from '../../../components/account/forms.tsx';
import { copy } from '../../../copy/account.ts';

export const metadata = { title: copy.forgotTitle };
export default function ForgotPage() {
  return (
    <div className="account-page">
      <h1>{copy.forgotTitle}</h1>
      <ForgotForm />
    </div>
  );
}
