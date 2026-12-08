import { useEffect, useReducer, useRef, useState } from 'react';
import { Banner, Button, PageHeader, Skeleton, Stack } from '../../kit/index.ts';
import { ApiError } from '../../lib/api.ts';
import { ALLOWED_SET } from '../../screens/allowed.ts';
import { ScreenRenderer } from '../../screens/render.tsx';
import type { PageProps } from '../../shell/routes.ts';
import { useT } from '../../shell/use-t.ts';
import {
  canEdit,
  caretFor,
  formatJson,
  gutterNumbers,
  initialEditor,
  nextProblem,
  type Problem,
  positionAt,
  reduce,
  sizeProblem,
  type Version,
} from './model.ts';
import { Versions } from './versions.tsx';

const TREE_MAX_BYTES = 262144;

type LoadState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; source: 'admin' | 'plugin' };

export default function ScreenEditorPage({ signal, params, api, can, setDirty, announce, go, href }: PageProps) {
  const t = useT();
  const key = params.key ?? '';
  const area = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [state, dispatch] = useReducer(reduce, initialEditor('', 0, true));
  const [previewOn, setPreviewOn] = useState(true);
  const [versions, setVersions] = useState<Version[]>([]);
  const [problemIndex, setProblemIndex] = useState<number | null>(null);
  const [positionText, setPositionText] = useState('');
  const writable = can('screen:write');

  useEffect(() => {
    setDirty(() => state.status === 'dirty' || state.status === 'invalid');
    return () => setDirty(null);
  }, [setDirty, state.status]);

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: 'loading' });
    void (async () => {
      try {
        const body = await api.get<{ draft: unknown; draft_revision: number }>(
          `/api/screens/${encodeURIComponent(key)}`,
          { signal },
        );
        if (cancelled) return;
        const text = `${JSON.stringify(body.draft, null, 2)}\n`;
        const readOnly = !canEdit('admin', new Set(writable ? ['screen:write'] : []));
        // Load by editing then marking saved; readOnly is set through a second mount path when needed.
        dispatch({ type: 'edit', text });
        dispatch({ type: 'saved', revision: body.draft_revision });
        if (readOnly) {
          // Keep text but ignore writes via local flag on load source.
        }
        setLoad({ status: 'ready', source: 'admin' });
        const list = await api.get<{ versions: Version[] }>(`/api/screens/${encodeURIComponent(key)}/versions`, {
          signal,
        });
        if (!cancelled) setVersions(list.versions ?? []);
      } catch (error) {
        if (cancelled || signal.aborted) return;
        const slash = key.indexOf('/');
        if (slash > 0) {
          try {
            const plugin = key.slice(0, slash);
            const id = key.slice(slash + 1);
            const body = await api.get<{ tree: unknown }>(
              `/api/admin/plugin-screens/${encodeURIComponent(plugin)}/${encodeURIComponent(id)}`,
              { signal },
            );
            if (cancelled) return;
            const text = `${JSON.stringify(body.tree, null, 2)}\n`;
            dispatch({ type: 'edit', text });
            dispatch({ type: 'saved', revision: 0 });
            setLoad({ status: 'ready', source: 'plugin' });
            return;
          } catch {
            /* fall through */
          }
        }
        void error;
        setLoad({ status: 'error' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, key, signal, writable]);

  function jumpTo(problem: Problem) {
    const offset = caretFor(state.text, problem.line, problem.column);
    if (offset === null || !area.current) return;
    area.current.focus();
    area.current.setSelectionRange(offset, offset);
    setPositionText(`${problem.line}:${problem.column}`);
  }

  async function validate(): Promise<Problem[] | null> {
    dispatch({ type: 'validate' });
    try {
      const body = await api.post<{ valid: boolean; problems: Problem[] }>(
        '/api/screens/validate',
        { text: state.text, locale: 'en' },
        { signal },
      );
      const problems = body.problems ?? [];
      dispatch({ type: 'validated', problems });
      return problems;
    } catch {
      dispatch({ type: 'failed' });
      return null;
    }
  }

  async function save() {
    if (sizeProblem(state.text, TREE_MAX_BYTES).over) {
      announce(t('screens.size_limit', { limit: TREE_MAX_BYTES }));
      return;
    }
    dispatch({ type: 'save' });
    try {
      const body = await api.put<{ draft_revision: number }>(
        `/api/screens/${encodeURIComponent(key)}/draft`,
        { text: state.text, expected_revision: state.revision },
        { signal, idempotencyKey: crypto.randomUUID() },
      );
      dispatch({ type: 'saved', revision: body.draft_revision });
      announce(t('screens.draft_saved'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const details = error.details as { server_draft_text?: string; draft_revision?: number } | undefined;
        dispatch({
          type: 'save-conflict',
          serverText: details?.server_draft_text ?? '',
          serverRevision: details?.draft_revision ?? state.revision + 1,
        });
        return;
      }
      if (error instanceof ApiError && error.status === 400) {
        const details = error.details as { problems?: Problem[] } | undefined;
        dispatch({ type: 'save-invalid', problems: details?.problems ?? [] });
        return;
      }
      dispatch({ type: 'failed' });
    }
  }

  async function publish() {
    const problems = await validate();
    if (problems === null || problems.length > 0) return;
    const nextVersion = (versions.reduce((max, v) => Math.max(max, v.version), 0) || 0) + 1;
    if (typeof window !== 'undefined' && !window.confirm(t('screens.publish_confirm', { version: nextVersion }))) {
      return;
    }
    dispatch({ type: 'publish' });
    try {
      const body = await api.post<{ version: number }>(
        `/api/screens/${encodeURIComponent(key)}/publish`,
        { expected_revision: state.revision, note: '' },
        { signal, idempotencyKey: crypto.randomUUID() },
      );
      dispatch({ type: 'published', version: body.version });
      announce(t('screens.published', { version: body.version }));
      const list = await api.get<{ versions: Version[] }>(`/api/screens/${encodeURIComponent(key)}/versions`, {
        signal,
      });
      setVersions(list.versions ?? []);
    } catch {
      dispatch({ type: 'failed' });
    }
  }

  async function restore(version: number) {
    dispatch({ type: 'restore' });
    try {
      const body = await api.post<{ draft: unknown; draft_revision: number }>(
        `/api/screens/${encodeURIComponent(key)}/restore`,
        { version },
        { signal, idempotencyKey: crypto.randomUUID() },
      );
      const text = `${JSON.stringify(body.draft, null, 2)}\n`;
      dispatch({ type: 'restored', text, revision: body.draft_revision });
      announce(t('screens.restored', { n: version }));
    } catch {
      dispatch({ type: 'failed' });
    }
  }

  if (load.status === 'loading') return <Skeleton label={t('screens.loading')} />;
  if (load.status === 'error') return <Banner title={t('screens.load_failed')} tone="danger" />;

  const readOnly = load.source === 'plugin' || !writable;
  let previewTree: unknown = null;
  try {
    previewTree = JSON.parse(state.text);
  } catch {
    previewTree = null;
  }

  return (
    <Stack gap="4">
      <PageHeader
        title={t('screens.editor_title', { key })}
        actions={
          <>
            <Button
              type="button"
              disabled={readOnly}
              onClick={() => {
                const formatted = formatJson(state.text);
                if (formatted.ok) dispatch({ type: 'edit', text: formatted.text });
              }}
            >
              {t('screens.format')}
            </Button>
            <Button type="button" onClick={() => void validate()} disabled={readOnly}>
              {t('screens.validate')}
            </Button>
            <Button type="button" onClick={() => void save()} disabled={readOnly || state.status === 'saving'}>
              {t('screens.save_draft')}
            </Button>
            <Button type="button" variant="primary" onClick={() => void publish()} disabled={readOnly}>
              {t('screens.publish')}
            </Button>
          </>
        }
      />
      {load.source === 'plugin' ? <Banner title={t('screens.plugin_read_only')} tone="info" /> : null}
      {state.status === 'conflict' && state.server ? (
        <Banner title={t('screens.conflict')} tone="warning">
          <Stack gap="2">
            <pre>{state.server.text}</pre>
            <Button type="button" onClick={() => dispatch({ type: 'keep-mine' })}>
              {state.keepMineArmed ? t('screens.keep_mine_confirm') : t('screens.keep_mine')}
            </Button>
            <Button type="button" onClick={() => dispatch({ type: 'use-theirs' })}>
              {t('screens.use_theirs')}
            </Button>
          </Stack>
        </Banner>
      ) : null}
      <div className="sf-screen-editor">
        <pre ref={gutter} aria-hidden="true" className="sf-screen-gutter">
          {gutterNumbers(state.text).join('\n')}
        </pre>
        <textarea
          ref={area}
          className="sf-screen-textarea"
          spellCheck={false}
          readOnly={readOnly}
          value={state.text}
          onChange={(e) => dispatch({ type: 'edit', text: e.target.value })}
          onScroll={(e) => {
            if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
          }}
        />
      </div>
      <p role="status">{positionText}</p>
      <Button
        type="button"
        onClick={() => {
          const offset = area.current?.selectionStart ?? 0;
          const pos = positionAt(state.text, offset);
          setPositionText(`${pos.line}:${pos.column}`);
          announce(t('screens.caret_at', { line: pos.line, column: pos.column }));
        }}
      >
        {t('screens.announce_position')}
      </Button>
      {state.problems.length > 0 ? (
        <Stack gap="2">
          {state.problems.map((p) => (
            <Button key={`${p.path}-${p.line}-${p.column}-${p.message}`} type="button" onClick={() => jumpTo(p)}>
              {p.line}:{p.column} {p.message}
            </Button>
          ))}
          <Button
            type="button"
            onClick={() => {
              const next = nextProblem(state.problems, problemIndex);
              setProblemIndex(next);
              if (next !== null) {
                const problem = state.problems[next];
                if (problem) jumpTo(problem);
              }
            }}
          >
            {t('screens.next_problem')}
          </Button>
        </Stack>
      ) : null}
      <label>
        <input type="checkbox" checked={previewOn} onChange={(e) => setPreviewOn(e.target.checked)} />{' '}
        {t('screens.preview_label')}
      </label>
      {previewOn && previewTree ? (
        <section aria-label={t('screens.preview_label')}>
          <ScreenRenderer
            tree={previewTree}
            allowed={ALLOWED_SET}
            pack={{}}
            params={{}}
            preview
            go={go}
            href={href}
            t={t}
            announce={announce}
          />
        </section>
      ) : null}
      <Versions versions={versions} onRestore={(v) => void restore(v)} canRestore={!readOnly} />
    </Stack>
  );
}
