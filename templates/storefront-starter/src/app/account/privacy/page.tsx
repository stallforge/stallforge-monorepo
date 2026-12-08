import { DeleteAccount } from '../../../components/account/delete-account.tsx'; // VERIFY: client component, below; one more file beyond the task list
import { copy } from '../../../copy/account.ts';

export const dynamic = 'force-dynamic';
export const metadata = { title: copy.privacyTitle };

export default function PrivacyPage() {
  return (
    <div className="account-page">
      <h1>{copy.privacyTitle}</h1>
      <section aria-labelledby="export-title">
        <h2 id="export-title">{copy.exportTitle}</h2>
        <p>{copy.exportBody}</p>
        {/* A plain POST works without script. The download is an attachment, so the page stays where it is. */}
        <form method="post" action="/account/privacy/export">
          <button type="submit" className="button-secondary">
            {copy.exportButton}
          </button>
        </form>
      </section>
      <section aria-labelledby="delete-title">
        <h2 id="delete-title">{copy.deleteAccountTitle}</h2>
        <DeleteAccount />
      </section>
    </div>
  );
}
