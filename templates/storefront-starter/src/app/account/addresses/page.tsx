// addresses/page.tsx

import { AddressForm } from '../../../components/account/address-form.tsx';
import { ConfirmDialog } from '../../../components/account/confirm-dialog.tsx';
import { copy } from '../../../copy/account.ts';
import { listAddresses } from '../../../lib/account.ts';
import { accountDeps, answerOrRedirect } from '../../../lib/account-deps.ts';
import { deleteAddressAction } from '../../actions/account.ts';

export const dynamic = 'force-dynamic';
export const metadata = { title: copy.addressesTitle };

type Address = {
  id: string;
  first_name: string;
  last_name: string;
  line1: string;
  line2: string | null;
  city: string;
  postal_code: string;
  country: string;
  is_default?: boolean;
};

export default async function AddressesPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string; edit?: string; add?: string }>;
}) {
  const params = await searchParams;
  const deps = await accountDeps();
  const answer = answerOrRedirect(await listAddresses(deps), '/account/addresses', deps.siteUrl);
  if (answer === null || !answer.ok)
    return (
      <div className="account-page">
        <h1>{copy.addressesTitle}</h1>
        <p role="alert">{copy.sectionError}</p>
      </div>
    );
  const items = (answer.body as { items: Address[] }).items;
  const editing = params.edit ? (items.find((item) => item.id === params.edit) ?? null) : null;
  if (params.edit && editing === null)
    return (
      <div className="account-page">
        <h1>{copy.addressesTitle}</h1>
        <p role="alert">{copy.addressNotFound}</p>
      </div>
    ); // a foreign id reads as missing
  return (
    <div className="account-page">
      <h1>{copy.addressesTitle}</h1>
      {params.notice ? <p role="status">{copy.notices[params.notice] ?? null}</p> : null}
      {editing ? (
        <section aria-labelledby="edit-title">
          <h2 id="edit-title">{copy.editAddress}</h2>
          <AddressForm address={editing} />
        </section>
      ) : (
        <>
          <ul className="address-list">
            {items.map((item) => (
              <li key={item.id}>
                <address>
                  <span className="address-row">
                    {item.first_name} {item.last_name}
                  </span>
                  <span className="address-row">{item.line1}</span>
                  {item.line2 ? <span className="address-row">{item.line2}</span> : null}
                  <span className="address-row">
                    {item.postal_code} {item.city}
                  </span>
                  <span className="address-row">{item.country}</span>
                </address>
                <a href={`/account/addresses?edit=${encodeURIComponent(item.id)}`}>
                  {copy.edit}
                  <span className="visually-hidden"> {item.line1}</span>
                </a>
                <ConfirmDialog
                  openLabel={copy.delete}
                  title={copy.deleteAddressTitle}
                  body={<p>{copy.deleteAddressBody(`${item.line1}, ${item.city}`)}</p>}
                  confirmLabel={copy.deleteAddressConfirm}
                  dismissLabel={copy.cancel}
                  action={deleteAddressAction}
                  hidden={{ id: item.id }}
                />
              </li>
            ))}
          </ul>
          <section aria-labelledby="add-title">
            <h2 id="add-title">{copy.addAddress}</h2>
            <AddressForm />
          </section>
        </>
      )}
    </div>
  );
}
