/**
 * A dictionary fragment: whole phrases (matched as written, or upper-cased — the HUD upper-cases many), and patterns for
 * phrases with live values in them. A pattern's replacement is a string with $1… groups, or a function given the match
 * and `tr` (to translate a captured phrase in turn). See src/i18n/index.ts for how a line is looked up.
 */
export type Replacement = string | ((m: RegExpExecArray, tr: (s: string) => string) => string);
export interface Dictionary { exact: Record<string, string>; patterns: [RegExp, Replacement][] }
