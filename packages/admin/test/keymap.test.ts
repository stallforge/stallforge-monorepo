import assert from 'node:assert/strict';
import test from 'node:test';
// VERIFY: the English shell strings live in locales/en/shell.json as a flat key to text object.
import shellPack from '../locales/en/shell.json' with { type: 'json' };
import {
  BINDINGS,
  type Binding,
  CHORD_WINDOW_MS,
  createKeymap,
  helpRows,
  isTypingTarget,
  type KeyContext,
  type KeyInput,
  missingHelp,
} from '../src/shell/keymap.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
});
const PAGE: KeyContext = { typing: false, overlay: 'none', hasSearch: true };
function setup(platform = 'Linux x86_64', shortcuts = true) {
  let t = 1000;
  const state = { shortcuts };
  const handle = createKeymap({ platform, now: () => t, shortcuts: () => state.shortcuts });
  return {
    handle,
    tick: (ms: number) => {
      t += ms;
    },
    state,
  };
}

test('Mod is Control on Linux and Windows, Command on Apple platforms', () => {
  assert.equal(setup('Linux x86_64').handle(key('k', { ctrlKey: true }), PAGE), 'palette');
  assert.equal(setup('Win32').handle(key('K', { ctrlKey: true }), PAGE), 'palette');
  assert.equal(setup('MacIntel').handle(key('k', { metaKey: true }), PAGE), 'palette');
  assert.equal(setup('MacIntel').handle(key('k', { ctrlKey: true }), PAGE), null);
  assert.equal(setup('Linux').handle(key('k', { metaKey: true }), PAGE), null);
});
test('Mod+K works inside a text field and Mod+S too, other Mod chords do not exist', () => {
  const { handle } = setup();
  const typing = { ...PAGE, typing: true };
  assert.equal(handle(key('k', { ctrlKey: true }), typing), 'palette');
  assert.equal(handle(key('s', { ctrlKey: true }), typing), 'save');
  assert.equal(handle(key('j', { ctrlKey: true }), typing), null);
});
test('the go-to chord fires inside the window and not after it', () => {
  const a = setup();
  assert.equal(a.handle(key('g'), PAGE), null);
  a.tick(CHORD_WINDOW_MS);
  assert.equal(a.handle(key('p'), PAGE), 'go-platform');
  const b = setup();
  b.handle(key('g'), PAGE);
  b.tick(CHORD_WINDOW_MS + 1);
  assert.equal(b.handle(key('p'), PAGE), null);
});
test('all four go-to chords resolve', () => {
  const { handle } = setup();
  const seen = ['h', 's', 'c', 'p'].map((second) => {
    handle(key('g'), PAGE);
    return handle(key(second), PAGE);
  });
  assert.deepEqual(seen, ['go-home', 'go-sell', 'go-configure', 'go-platform']);
});
test('a wrong second key cancels the chord and is handled as a fresh key', () => {
  const { handle } = setup();
  handle(key('g'), PAGE);
  assert.equal(handle(key('j'), PAGE), 'row-next');
  assert.equal(handle(key('h'), PAGE), null); // the chord is gone
});
test('g then g starts a new chord rather than doing nothing', () => {
  const { handle } = setup();
  handle(key('g'), PAGE);
  assert.equal(handle(key('g'), PAGE), null);
  assert.equal(handle(key('h'), PAGE), 'go-home');
});
test('no single key fires in a text field, and the chord does not arm there', () => {
  const { handle } = setup();
  const typing = { ...PAGE, typing: true };
  for (const k of ['?', '/', 'j', 'k', 'x', 'g']) assert.equal(handle(key(k), typing), null, k);
  assert.equal(handle(key('h'), typing), null);
});
test('no single key fires while a dialog or the palette is open', () => {
  const { handle } = setup();
  for (const overlay of ['dialog', 'palette'] as const)
    for (const k of ['?', 'j', 'x']) assert.equal(handle(key(k), { ...PAGE, overlay }), null, `${overlay} ${k}`);
});
test('Escape closes the top overlay only when one is open', () => {
  const { handle } = setup();
  assert.equal(handle(key('Escape'), { ...PAGE, overlay: 'dialog' }), 'close-overlay');
  assert.equal(handle(key('Escape'), { ...PAGE, overlay: 'palette', typing: true }), 'close-overlay');
  assert.equal(handle(key('Escape'), PAGE), null);
});
test('Mod+K does not open the palette over another modal dialog, and toggles from inside the palette', () => {
  const { handle } = setup();
  assert.equal(handle(key('k', { ctrlKey: true }), { ...PAGE, overlay: 'dialog' }), null);
  assert.equal(handle(key('k', { ctrlKey: true }), { ...PAGE, overlay: 'palette', typing: true }), 'palette');
});
test('with shortcuts off only Mod+K, Mod+S and Escape remain', () => {
  const { handle } = setup('Linux', false);
  for (const k of ['?', '/', 'j', 'g']) assert.equal(handle(key(k), PAGE), null, k);
  assert.equal(handle(key('g'), PAGE), null);
  assert.equal(handle(key('h'), PAGE), null);
  assert.equal(handle(key('k', { ctrlKey: true }), PAGE), 'palette');
  assert.equal(handle(key('Escape'), { ...PAGE, overlay: 'dialog' }), 'close-overlay');
});
test('the switch is read on every key, so turning it off takes effect at once', () => {
  const s = setup();
  assert.equal(s.handle(key('?'), PAGE), 'help');
  s.state.shortcuts = false;
  assert.equal(s.handle(key('?'), PAGE), null);
});
test('/ needs a page search field', () => {
  const { handle } = setup();
  assert.equal(handle(key('/'), PAGE), 'focus-search');
  assert.equal(handle(key('/'), { ...PAGE, hasSearch: false }), null);
});
test('held keys, composition and handled events are ignored', () => {
  const { handle } = setup();
  assert.equal(handle(key('?', { repeat: true }), PAGE), null);
  assert.equal(handle(key('?', { isComposing: true }), PAGE), null);
  assert.equal(handle(key('?', { defaultPrevented: true }), PAGE), null);
});
test('Alt or Control with a character key is never a shortcut', () => {
  const { handle } = setup();
  assert.equal(handle(key('?', { altKey: true }), PAGE), null);
  assert.equal(handle(key('j', { ctrlKey: false, metaKey: true }), PAGE), null);
});
test('isTypingTarget covers text fields, selects and editable content, not buttons or checkboxes', () => {
  assert.equal(isTypingTarget({ tagName: 'INPUT', type: 'text' }), true);
  assert.equal(isTypingTarget({ tagName: 'INPUT' }), true);
  assert.equal(isTypingTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTypingTarget({ tagName: 'SELECT' }), true);
  assert.equal(isTypingTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTypingTarget({ tagName: 'INPUT', type: 'checkbox' }), false);
  assert.equal(isTypingTarget({ tagName: 'BUTTON' }), false);
  assert.equal(isTypingTarget(null), false);
});
// binding table and help rows
test('every binding has a help row and a copy key in the English pack', () => {
  assert.deepEqual(missingHelp(BINDINGS, shellPack), []);
  assert.equal(helpRows().length, BINDINGS.length);
});
test('a binding added without a help row is caught (the mutation)', () => {
  const broken: Binding[] = [
    ...BINDINGS,
    { id: 'row-select', keys: ['z'], helpKey: 'shell.shortcut_missing', kind: 'character' },
  ];
  assert.deepEqual(missingHelp(broken, shellPack), ['row-select']);
});
test('no two bindings share a key sequence', () => {
  const seen = new Set<string>();
  for (const b of BINDINGS) {
    const id = b.keys.join(' ');
    assert.ok(!seen.has(id), id);
    seen.add(id);
  }
});
test('help rows show Cmd on Apple platforms and Ctrl elsewhere', () => {
  assert.deepEqual(helpRows(BINDINGS, 'MacIntel').find((r) => r.id === 'palette')!.keys, ['Cmd+K']);
  assert.deepEqual(helpRows(BINDINGS, 'Linux').find((r) => r.id === 'palette')!.keys, ['Ctrl+K']);
});
