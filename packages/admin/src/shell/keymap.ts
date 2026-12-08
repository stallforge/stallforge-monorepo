// Key handling as a pure function: the shell passes each keydown in and acts on the answer. The platform string, the
// clock and the typing-target test are injected so tests need no browser.
export type ActionId =
  | 'palette'
  | 'save'
  | 'help'
  | 'close-overlay'
  | 'go-home'
  | 'go-sell'
  | 'go-configure'
  | 'go-platform'
  | 'focus-search'
  | 'row-next'
  | 'row-prev'
  | 'row-select';
export type Binding = {
  id: ActionId;
  /** One entry per key press: ['Mod+K'] or ['g', 'h']. */
  keys: readonly string[];
  /** Copy key for the help row. */
  helpKey: string;
  /** `always` works with shortcuts off; `character` is a single-key shortcut that the master switch turns off. */
  kind: 'always' | 'character';
  /** True when the binding fires while focus is in a text field. */
  inInputs?: boolean;
};

export const CHORD_WINDOW_MS = 1200;
export const BINDINGS: readonly Binding[] = [
  { id: 'palette', keys: ['Mod+K'], helpKey: 'shell.shortcut_palette', kind: 'always', inInputs: true },
  { id: 'save', keys: ['Mod+S'], helpKey: 'shell.shortcut_save', kind: 'always', inInputs: true },
  { id: 'close-overlay', keys: ['Escape'], helpKey: 'shell.shortcut_close', kind: 'always', inInputs: true },
  { id: 'help', keys: ['?'], helpKey: 'shell.shortcut_help', kind: 'character' },
  { id: 'go-home', keys: ['g', 'h'], helpKey: 'shell.shortcut_go_home', kind: 'character' },
  { id: 'go-sell', keys: ['g', 's'], helpKey: 'shell.shortcut_go_sell', kind: 'character' },
  { id: 'go-configure', keys: ['g', 'c'], helpKey: 'shell.shortcut_go_configure', kind: 'character' },
  { id: 'go-platform', keys: ['g', 'p'], helpKey: 'shell.shortcut_go_platform', kind: 'character' },
  { id: 'focus-search', keys: ['/'], helpKey: 'shell.shortcut_search', kind: 'character' },
  { id: 'row-next', keys: ['j'], helpKey: 'shell.shortcut_row_next', kind: 'character' },
  { id: 'row-prev', keys: ['k'], helpKey: 'shell.shortcut_row_prev', kind: 'character' },
  { id: 'row-select', keys: ['x'], helpKey: 'shell.shortcut_row_select', kind: 'character' },
];

export type KeyInput = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
};
export type KeyContext = {
  /** True when focus is in an input, textarea, select or contenteditable element. */
  typing: boolean;
  /** `palette` and `dialog` are the open modal layers; `none` means the page has focus. */
  overlay: 'none' | 'palette' | 'dialog';
  /** The page declared a search or filter field. */
  hasSearch: boolean;
};
export type KeymapOptions = {
  platform: string;
  now: () => number;
  shortcuts: () => boolean;
  bindings?: readonly Binding[];
};

export const isApple = (platform: string) => /^(Mac|iPhone|iPad|iPod)/i.test(platform);

/** Tells the shell whether a focus target is a text field. Takes a plain shape so it runs without a DOM. */
export function isTypingTarget(
  target: { tagName?: string; isContentEditable?: boolean; type?: string } | null,
): boolean {
  if (target === null) return false;
  if (target.isContentEditable === true) return true;
  const tag = (target.tagName ?? '').toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag !== 'input') return false;
  return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(
    (target.type ?? 'text').toLowerCase(),
  );
}

export function createKeymap(options: KeymapOptions) {
  const bindings = options.bindings ?? BINDINGS;
  const apple = isApple(options.platform);
  let armed: { key: string; at: number } | null = null;

  const press = (e: KeyInput): string => {
    const mod = apple ? e.metaKey : e.ctrlKey;
    const foreign = apple ? e.ctrlKey : e.metaKey; // the other platform's modifier is never a binding
    if (mod && !foreign && !e.altKey) return `Mod+${e.key.length === 1 ? e.key.toUpperCase() : e.key}`;
    if (e.ctrlKey || e.metaKey || e.altKey) return '';
    return e.key;
  };

  /** Returns the action to run, or null when the key is not for the keymap. The caller prevents default on a non-null answer. */
  return function handle(e: KeyInput, ctx: KeyContext): ActionId | null {
    if (e.isComposing === true || e.defaultPrevented === true) return null;
    const label = press(e);
    if (label === '') {
      armed = null;
      return null;
    }
    const switchedOn = options.shortcuts();
    const modal = ctx.overlay !== 'none';

    if (label === 'Escape') {
      armed = null;
      return modal ? 'close-overlay' : null;
    }
    if (label.startsWith('Mod+')) {
      armed = null;
      const hit = bindings.find((b) => b.keys.length === 1 && b.keys[0] === label);
      if (hit === undefined) return null;
      if (ctx.overlay === 'dialog') return null; // a modal dialog other than the palette keeps its own keys
      if (ctx.typing && hit.inInputs !== true) return null;
      return hit.id;
    }

    // Everything below is a single-character shortcut.
    if (!switchedOn || ctx.typing || modal || e.repeat === true) {
      armed = null;
      return null;
    }
    const now = options.now();
    if (armed !== null && now - armed.at <= CHORD_WINDOW_MS) {
      const first = armed.key;
      armed = null;
      const hit = bindings.find(
        (b) => b.kind === 'character' && b.keys.length === 2 && b.keys[0] === first && b.keys[1] === label,
      );
      if (hit !== undefined) return hit.id;
      // Not a chord: fall through so this key is handled as a fresh key press.
    }
    armed = null;
    if (bindings.some((b) => b.kind === 'character' && b.keys.length === 2 && b.keys[0] === label)) {
      armed = { key: label, at: now };
      return null;
    }
    const hit = bindings.find((b) => b.kind === 'character' && b.keys.length === 1 && b.keys[0] === label);
    if (hit === undefined) return null;
    if (hit.id === 'focus-search' && !ctx.hasSearch) return null;
    return hit.id;
  };
}

/** Help rows come from the table, so the list cannot drift from the bindings. */
export function helpRows(bindings: readonly Binding[] = BINDINGS, platform = 'Linux') {
  const mod = isApple(platform) ? 'Cmd' : 'Ctrl';
  return bindings.map((b) => ({
    id: b.id,
    helpKey: b.helpKey,
    keys: b.keys.map((k) => k.replace('Mod', mod)),
    kind: b.kind,
  }));
}
/** Bindings with no help copy in the given English pack. The test uses this with a deliberately broken table too. */
export function missingHelp(bindings: readonly Binding[], pack: Readonly<Record<string, string>>): string[] {
  return bindings
    .filter((b) => b.helpKey === '' || typeof pack[b.helpKey] !== 'string' || pack[b.helpKey] === '')
    .map((b) => b.id);
}
