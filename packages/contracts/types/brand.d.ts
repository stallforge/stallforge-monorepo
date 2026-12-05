export interface Brand {
  readonly displayName: string;
  readonly slug: string;
  readonly packageScope: string;
  readonly cliName: string;
}
export declare const brand: Brand;
export declare function brandLiterals(value?: Brand): string[];
