import { type Inline, parseDescription } from '../lib/description.ts';

function renderInline(part: Inline, key: number) {
  if ('strong' in part) return <strong key={key}>{part.strong}</strong>;
  if ('em' in part) return <em key={key}>{part.em}</em>;
  if ('link' in part) {
    return (
      <a key={key} href={part.link.href} rel="noopener noreferrer nofollow" target="_blank">
        {part.link.label}
        <span className="visually-hidden"> (opens in a new tab)</span>
      </a>
    );
  }
  return <span key={key}>{part.text}</span>;
}

export function Description({ text }: { text: string }) {
  return (
    <div className="description">
      {parseDescription(text).map((block) => {
        const key = JSON.stringify(block);
        if (block.type === 'p') {
          return <p key={key}>{block.inlines.map(renderInline)}</p>;
        }
        return (
          <ul key={key}>
            {block.items.map((item) => (
              <li key={JSON.stringify(item)}>{item.map(renderInline)}</li>
            ))}
          </ul>
        );
      })}
    </div>
  );
}
