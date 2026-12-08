import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { errorsOf, type MappedErrors, mapLocalProblems, mapServerErrors, type Translate } from '../../forms/errors.ts';
import { FormRenderer } from '../../forms/form-renderer.tsx';
import { describe, type FormAnswer, type FormDescription } from '../../forms/model.ts';
import { INITIAL, nextSave } from '../../forms/save-machine.ts';
import { buildSaveBody, dirtyIds, type FormState, initialState, rebase, valuesForRules } from '../../forms/values.ts';
import { visibleIds } from '../../forms/visibility.ts';
import { Banner, Button, Skeleton, Stack } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import type { PageProps } from '../../shell/routes.ts';
import { useNavLabel, useT } from '../../shell/use-t.ts';

type Loaded =
  | { status: 'loading' }
  | { status: 'forbidden' }
  | { status: 'empty' }
  | { status: 'error' }
  | { status: 'ready'; desc: FormDescription; form: FormState };

const base = (owner: string) => `/api/admin/settings-form/${encodeURIComponent(owner)}`;

type AnswerPair = { status: number; body: unknown };

async function answer(call: Promise<unknown>) {
  try {
    const body: unknown = await call;
    const ok: AnswerPair = { status: 200, body };
    return ok;
  } catch (error) {
    if (error instanceof ApiError) {
      const failed: AnswerPair = {
        status: error.status,
        body: { error: { code: error.code, details: error.details } },
      };
      return failed;
    }
    const offline: AnswerPair = { status: 0, body: null };
    return offline;
  }
}

export default function PluginSettings({ signal, params, setDirty, api, can, announce }: PageProps) {
  const t = useT();
  const label = useNavLabel();
  const owner = params.owner ?? '';
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [save, dispatch] = useReducer(nextSave, INITIAL);
  const [errors, setErrors] = useState<MappedErrors | null>(null);
  const [theirs, setTheirs] = useState<FormDescription | null>(null);
  const idem = useRef<{ body: string; key: string } | null>(null);

  const tr: Translate = useMemo(
    () => ({
      has: (k) => {
        const v = t(k); // i18n-dynamic: settings.
        return v !== k && !v.startsWith('[[');
      },
      t,
    }),
    [t],
  );

  const load = useCallback(async () => {
    setLoaded({ status: 'loading' });
    try {
      const raw = await api.get<FormAnswer>(base(owner), { signal });
      if (raw.error) return setLoaded({ status: 'error' });
      const desc = describe(raw, () => {});
      setLoaded(desc.fields.length === 0 ? { status: 'empty' } : { status: 'ready', desc, form: initialState(desc) });
    } catch (error) {
      if (signal.aborted) return;
      setLoaded(
        error instanceof ApiError && error.status === 403
          ? { status: 'forbidden' }
          : error instanceof ApiError && error.status === 404
            ? { status: 'empty' }
            : { status: 'error' },
      );
    }
  }, [api, owner, signal]);
  useEffect(() => {
    void load();
  }, [load]);

  const dirtyNow = loaded.status === 'ready' && dirtyIds(loaded.desc, loaded.form).length > 0;
  useEffect(() => {
    setDirty(dirtyNow ? () => true : null);
    return () => setDirty(null);
  }, [dirtyNow, setDirty]);

  if (loaded.status === 'loading') return <Skeleton label={t('generic.loading', { thing: t('settings.title') })} />;
  if (loaded.status === 'forbidden') {
    return (
      <Banner title={t('generic.forbidden_title')} tone="danger">
        {t('generic.forbidden_body', { permission: 'setting:read' })}
      </Banner>
    );
  }
  if (loaded.status === 'empty') {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('settings.empty_title')}
        </h1>
        <p>{t('settings.empty_body')}</p>
      </Stack>
    );
  }
  if (loaded.status === 'error') {
    return (
      <Stack gap="3">
        <h1 data-page-heading tabIndex={-1}>
          {t('generic.region_failed_title')}
        </h1>
        <p>{t('generic.region_failed_body')}</p>
        <Button variant="primary" onClick={() => void load()}>
          {t('generic.try_again')}
        </Button>
      </Stack>
    );
  }

  const { desc, form } = loaded;
  const labels = Object.fromEntries(desc.fields.map((f) => [f.id, label(f.labelKey)]));
  const setForm = (next: FormState) => {
    setLoaded({ status: 'ready', desc, form: next });
    dispatch({ type: 'edit' });
  };

  async function onSave() {
    const built = buildSaveBody(desc, form, visibleIds(desc.fields, valuesForRules(desc, form)));
    if (!built.ok) {
      setErrors(mapLocalProblems(built.problems, labels, tr));
      return;
    }
    setErrors(null);
    dispatch({ type: 'save' });
    const text = JSON.stringify(built.body);
    if (idem.current?.body !== text) idem.current = { body: text, key: crypto.randomUUID() };
    const result = await answer(api.put(base(owner), built.body, { signal, idempotencyKey: idem.current.key }));
    dispatch({ type: 'answer', op: 'save', ...result });
    if (result.status === 200) {
      idem.current = null;
      announce(t('settings.saved'));
      await load();
    } else if (result.status === 409) {
      const fresh = await answer(api.get<FormAnswer>(base(owner), { signal }));
      if (fresh.status === 200) {
        const d = describe(fresh.body as FormAnswer);
        setTheirs(d);
        dispatch({ type: 'server-loaded', server: { version: d.version, values: d.values } });
      }
    } else if (result.status === 422 || result.status === 400) {
      const mapped = mapServerErrors(errorsOf(result.body), labels, owner, tr);
      setErrors(mapped);
      announce(t('settings.summary_title', { count: mapped.summary.length }));
    }
  }

  return (
    <Stack gap="4">
      <h1 data-page-heading tabIndex={-1}>
        {label(`${owner}.settings.title`)}
      </h1>
      {save.status === 'conflict' ? (
        <Banner title={t('generic.gn_07_title')} tone="danger">
          <p>{t('generic.gn_07_body')}</p>
          <div>
            <Button
              onClick={() => {
                dispatch({ type: 'reload' });
                void load();
              }}
            >
              {t('generic.gn_07_buttons')}
            </Button>
            <Button
              variant="secondary"
              disabled={theirs === null}
              onClick={() => {
                if (theirs === null) return;
                setLoaded({ status: 'ready', desc: theirs, form: rebase(desc, form, theirs) });
                dispatch({ type: 'keep-editing' });
                setTheirs(null);
              }}
            >
              {t('generic.gn_08_buttons')}
            </Button>
          </div>
          {theirs === null ? null : (
            <table>
              <caption className="ds-sr-only">{t('settings.conflict_table')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('settings.conflict_field')}</th>
                  <th scope="col">{t('settings.conflict_mine')}</th>
                  <th scope="col">{t('settings.conflict_theirs')}</th>
                </tr>
              </thead>
              <tbody>
                {dirtyIds(desc, form)
                  .filter((id) => desc.fields.find((f) => f.id === id)?.kind !== 'secret')
                  .map((id) => (
                    <tr key={id}>
                      <th scope="row">{labels[id]}</th>
                      <td>{String(form.raw[id])}</td>
                      <td>{String(theirs.values[id] ?? '')}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </Banner>
      ) : null}
      {save.status === 'forbidden' ? (
        <Banner title={t('generic.forbidden_title')} tone="danger">
          {t('generic.you_do_not_have_permission_to_do_that_ask_an_adm', { permission: 'setting:write' })}
        </Banner>
      ) : null}
      {save.status === 'failed' ? <Banner title={t('settings.save_failed')} tone="danger" /> : null}
      <FormRenderer
        desc={can('setting:write') ? desc : { ...desc, readonly: true }}
        state={form}
        onState={setForm}
        saveState={save}
        errors={errors}
        onSave={() => void onSave()}
        announce={announce}
      />
    </Stack>
  );
}
