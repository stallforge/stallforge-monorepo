export type Inline = { text: string } | { strong: string } | { em: string } | { link: { href: string; label: string } };
export type Block = { type: 'p'; inlines: Inline[] } | { type: 'ul'; items: Inline[][] };

export const MAX_DESCRIPTION_LENGTH = 20000;

/** Returns a normalised https URL, or null when the value is not a safe link target. */
export function safeHttpsUrl(raw: string): string | null {
  if (raw === '' || /\s/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  if (!url.hostname.includes('.')) return null;
  return url.href;
}

function cutAtBlockBoundary(text: string): string {
  if (text.length <= MAX_DESCRIPTION_LENGTH) return text;
  const head = text.slice(0, MAX_DESCRIPTION_LENGTH);
  const blank = head.lastIndexOf('\n\n');
  if (blank > 0) return head.slice(0, blank);
  const newline = head.lastIndexOf('\n');
  return newline > 0 ? head.slice(0, newline) : head;
}

// Order matters: a markdown link first, then strong, then em, then a bare https URL.
const TOKEN =
  /\[([^\]\n]{1,200})\]\(([^()\s]{1,2000})\)|\*\*([^*\n]+?)\*\*|\*([^*\s][^*\n]*?)\*|https:\/\/[^\s<>()[\]"']+/g;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

export function parseInlines(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  const pushText = (value: string) => {
    if (value === '') return;
    const previous = out.at(-1);
    if (previous !== undefined && 'text' in previous) previous.text += value;
    else out.push({ text: value });
  };
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    pushText(text.slice(last, start));
    last = start + match[0].length;
    if (match[1] !== undefined) {
      const href = safeHttpsUrl(match[2]);
      if (href === null) pushText(match[0]);
      else out.push({ link: { href, label: match[1].replaceAll('*', '') } });
    } else if (match[3] !== undefined) {
      out.push({ strong: match[3] });
    } else if (match[4] !== undefined) {
      out.push({ em: match[4] });
    } else {
      const trailing = TRAILING_PUNCTUATION.exec(match[0])?.[0] ?? '';
      const bare = trailing === '' ? match[0] : match[0].slice(0, -trailing.length);
      const href = safeHttpsUrl(bare);
      if (href === null) pushText(match[0]);
      else {
        out.push({ link: { href, label: bare } });
        pushText(trailing);
      }
    }
  }
  pushText(text.slice(last));
  return out;
}

const LIST_LINE = /^[-*] +(.+)$/;

export function parseDescription(input: string): Block[] {
  const text = cutAtBlockBoundary(input.replaceAll('\r\n', '\n').replaceAll('\r', '\n'));
  const blocks: Block[] = [];
  for (const chunk of text.split(/\n[ \t]*\n/)) {
    let paragraph: string[] = [];
    let list: Inline[][] = [];
    const flushParagraph = () => {
      if (paragraph.length > 0) blocks.push({ type: 'p', inlines: parseInlines(paragraph.join(' ')) });
      paragraph = [];
    };
    const flushList = () => {
      if (list.length > 0) blocks.push({ type: 'ul', items: list });
      list = [];
    };
    for (const raw of chunk.split('\n')) {
      const line = raw.trim();
      if (line === '') continue;
      const item = LIST_LINE.exec(line);
      if (item !== null) {
        flushParagraph();
        list.push(parseInlines(item[1]));
      } else {
        flushList();
        paragraph.push(line);
      }
    }
    flushParagraph();
    flushList();
  }
  return blocks;
}
