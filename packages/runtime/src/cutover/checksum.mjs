import { createHash } from 'node:crypto';

const MOD = 1n << 256n;
export const canonicalValue = (type, v) =>
  v === null || v === undefined
    ? 'n'
    : type === 'integer'
      ? `i${BigInt(v)}`
      : type === 'text'
        ? `t${v}`
        : (() => {
            throw new TypeError(`unsupported column type ${type}`);
          })();

export class TableDigest {
  count = 0;
  sum = 0n;
  add(columns, row) {
    const text = JSON.stringify(columns.map((c) => canonicalValue(c.type, row[c.name])));
    this.sum = (this.sum + BigInt(`0x${createHash('sha256').update(text).digest('hex')}`)) % MOD;
    this.count += 1;
  }
  hex() {
    return `${this.count}:${this.sum.toString(16).padStart(64, '0')}`;
  }
}

export function combineDigests(byTable) {
  const hash = createHash('sha256');
  for (const name of [...byTable.keys()].sort())
    hash.update(`${name}=${byTable.get(name)}
`);
  return `sha256:${hash.digest('hex')}`;
}
