// Checks that a migration uses only SQL that SQLite and PostgreSQL treat the same way. See the conventions in the plan:
// one column or constraint per line, closing parenthesis and semicolon on their own line, types TEXT, INTEGER, BIGINT.
const RULES = [
  [/\bAUTOINCREMENT\b/i, 'AUTOINCREMENT exists only in SQLite; ids are text made by the application'],
  [/\bINSERT\s+OR\s+\w+/i, 'INSERT OR exists only in SQLite; check first, then insert, inside the transaction'],
  [/\bREPLACE\s+INTO\b/i, 'REPLACE INTO exists only in SQLite; check first, then insert or update'],
  [
    /\bON\s+CONFLICT\b/i,
    'upserts differ between the engines; check first, then insert or update, inside the transaction',
  ],
  [/\bWITHOUT\s+ROWID\b/i, 'WITHOUT ROWID exists only in SQLite'],
  [/\bPRAGMA\b/i, 'PRAGMA exists only in SQLite'],
  [/\b(ATTACH|DETACH|VACUUM)\b/i, 'ATTACH, DETACH and VACUUM exist only in SQLite'],
  [/\b(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i, 'transaction control belongs to the runner, not to a migration'],
  [/\b(GLOB|ROWID)\b/i, 'GLOB and ROWID exist only in SQLite'],
  [/\b(datetime|strftime|julianday|date|time)\s*\(/i, 'date functions differ; the application writes UTC ISO text'],
  [/\bjson_\w+\s*\(|->>?/i, 'JSON operators differ; JSON is stored as text and read by the application'],
  [/\bCURRENT_(TIMESTAMP|DATE|TIME)\b/i, 'the application writes timestamps; defaults differ between the engines'],
  [/\b(BLOB|REAL|FLOAT|DOUBLE|BOOLEAN|NUMERIC|DECIMAL)\b/i, 'use TEXT, INTEGER or BIGINT only'],
  [/\bCREATE\s+(TEMP|TEMPORARY|VIRTUAL)\b/i, 'temporary and virtual tables exist only in SQLite'],
  [/\bSTRICT\b/i, 'STRICT tables exist only in SQLite'],
];
const ALLOWED_TYPES = new Set(['TEXT', 'INTEGER', 'BIGINT']);
const CONSTRAINT_START = /^(PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT)\b/i;

// Comments first, then string literals.
function strip(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''");
}

export function findDialectProblems(sql) {
  const text = strip(sql);
  const problems = [];
  for (const [pattern, why] of RULES) {
    const found = pattern.exec(text);
    if (found) problems.push(`${found[0].trim()}: ${why}`);
  }
  for (const block of text.matchAll(/CREATE\s+TABLE[^(]*\(([\s\S]*?)\n\s*\)\s*;/gi)) {
    for (const raw of block[1].split('\n')) {
      const line = raw.trim().replace(/,$/, '');
      if (line === '' || CONSTRAINT_START.test(line)) continue;
      if (/,(?![^(]*\))/.test(line)) {
        problems.push(
          `more than one definition on the line "${line.slice(0, 40)}": write one column or constraint per line`,
        );
        continue;
      }
      const column = /^"?([A-Za-z_][A-Za-z0-9_]*)"?\s+([A-Za-z]+)/.exec(line);
      if (!column) {
        problems.push(`unreadable column line "${line.slice(0, 40)}": write one column or constraint per line`);
        continue;
      }
      if (!ALLOWED_TYPES.has(column[2].toUpperCase())) {
        problems.push(`column ${column[1]} has type ${column[2]}: use TEXT, INTEGER or BIGINT`);
      }
    }
  }
  return problems;
}
