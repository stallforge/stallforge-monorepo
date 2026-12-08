// Tables for byte mode at error correction level M, versions 1 to 10.
// Source: ISO/IEC 18004 (data codeword and block tables, alignment pattern centres, format and version information).
export type VersionSpec = {
  readonly version: number;
  readonly ecPerBlock: number;
  /** Groups of blocks: [how many blocks, data codewords in each]. */
  readonly groups: readonly (readonly [number, number])[];
  readonly align: readonly number[];
};

export const VERSIONS_M: readonly VersionSpec[] = [
  { version: 1, ecPerBlock: 10, groups: [[1, 16]], align: [] },
  { version: 2, ecPerBlock: 16, groups: [[1, 28]], align: [6, 18] },
  { version: 3, ecPerBlock: 26, groups: [[1, 44]], align: [6, 22] },
  { version: 4, ecPerBlock: 18, groups: [[2, 32]], align: [6, 26] },
  { version: 5, ecPerBlock: 24, groups: [[2, 43]], align: [6, 30] },
  { version: 6, ecPerBlock: 16, groups: [[4, 27]], align: [6, 34] },
  { version: 7, ecPerBlock: 18, groups: [[4, 31]], align: [6, 22, 38] },
  {
    version: 8,
    ecPerBlock: 22,
    groups: [
      [2, 38],
      [2, 39],
    ],
    align: [6, 24, 42],
  },
  {
    version: 9,
    ecPerBlock: 22,
    groups: [
      [3, 36],
      [2, 37],
    ],
    align: [6, 26, 46],
  },
  {
    version: 10,
    ecPerBlock: 26,
    groups: [
      [4, 43],
      [1, 44],
    ],
    align: [6, 28, 50],
  },
];

/** 15-bit format information for level M with masks 0 to 7 (already XORed with 0x5412). */
export const FORMAT_M: readonly number[] = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];

/** 18-bit version information for versions 7 to 10. */
export const VERSION_INFO: Readonly<Record<number, number>> = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };

export const dataCodewords = (spec: VersionSpec): number =>
  spec.groups.reduce((n, [count, size]) => n + count * size, 0);
