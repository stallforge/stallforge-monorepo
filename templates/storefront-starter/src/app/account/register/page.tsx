import { RegisterForm } from '../../../components/account/forms.tsx';
import { copy } from '../../../copy/account.ts';
import { passwordRuleText } from '../../../lib/account.ts';

export const metadata = { title: copy.registerTitle };
export default function RegisterPage() {
  return (
    <div className="account-page">
      <h1>{copy.registerTitle}</h1>
      <RegisterForm rule={passwordRuleText()} />
    </div>
  );
}
