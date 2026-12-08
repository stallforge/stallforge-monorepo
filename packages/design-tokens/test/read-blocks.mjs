export function readBlocks(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = new Map();
  const walk = (source, prefix) => {
    for (const match of source.matchAll(/([^{}]+)\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
      const selector = match[1].trim().replace(/\s+/g, ' ');
      if (selector.startsWith('@media') || selector.startsWith('@supports')) {
        walk(match[2], `${selector} > `);
      } else {
        blocks.set(
          prefix + selector,
          Object.fromEntries([...match[2].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])),
        );
      }
    }
  };
  walk(text, '');
  return blocks;
}
