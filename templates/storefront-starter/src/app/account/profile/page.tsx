import { ProfileForm } from '../../../components/account/profile-form.tsx'; // VERIFY: a small client form with useActionState(updateProfileAction), same shape as AddressForm; one more file beyond the task list
import { copy } from '../../../copy/account.ts';
import { getMe } from '../../../lib/account.ts';
import { accountDeps, answerOrRedirect } from '../../../lib/account-deps.ts';

export const dynamic = 'force-dynamic';
export const metadata = { title: copy.profileTitle };

export default async function ProfilePage() {
  const deps = await accountDeps();
  const answer = answerOrRedirect(await getMe(deps), '/account/profile', deps.siteUrl);
  if (answer === null || !answer.ok)
    return (
      <div className="account-page">
        <h1>{copy.profileTitle}</h1>
        <p role="alert">{copy.sectionError}</p>
      </div>
    );
  const { customer } = answer.body as {
    customer: {
      email: string;
      first_name: string | null;
      last_name: string | null;
      phone: string | null;
      marketing_opt_in: boolean;
    };
  };
  return (
    <div className="account-page">
      <h1>{copy.profileTitle}</h1>
      <p>
        <strong>{copy.email}</strong> {customer.email}
      </p>
      <p>{copy.emailChangeLine}</p>
      <ProfileForm customer={customer} />
    </div>
  );
}
