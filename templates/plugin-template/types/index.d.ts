export declare const TEMPLATES_ROOT: string;
export declare function templatesRoot(): string;
export declare const COMMON: string;
export declare const PLACEHOLDERS: readonly string[];
export declare function listTemplates(): string[];
export declare function outputName(relative: string): string;
export declare function templateFiles(name: string): { path: string; text: string }[];
export declare function renderTemplate(text: string, values: Record<string, string>): string;
