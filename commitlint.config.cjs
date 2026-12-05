// Common commit rules for any project.
// Install: npm i -D @commitlint/cli @commitlint/config-conventional
//
// Per project, edit only these two values (or leave the defaults):
const REQUIRE_DCO = true; // true: every commit needs a "Signed-off-by:" line (git commit -s)
const PROJECT_ID_PATTERNS = ['\\b[A-Z]{2,5}-\\d{2}\\b', '\\bD-\\d{1,3}\\b']; // regex sources for ids that must never appear in git text,
// for example requirement or decision ids: ["\\b[A-Z]{2,5}-\\d{2}\\b", "\\bD-\\d{1,3}\\b"]

const planNumbering = new RegExp(
  [
    '\\(\\s*\\d+\\s*[-.]\\s*\\d+\\s*\\)', // a scope like (1-0) or (01.02)
    '\\b(phase|plan|task)[\\s-]?\\d+\\b', // phase 3, plan-2, task 4
    ...PROJECT_ID_PATTERNS,
  ].join('|'),
  'i',
);

module.exports = {
  extends: ['@commitlint/config-conventional'],
  plugins: [
    {
      rules: {
        'no-plan-references': (parsed) => {
          const text = parsed.raw || '';
          return [
            !planNumbering.test(text),
            'commit text must not contain plan, phase, task, requirement or decision numbering (for example feat(1-0): or phase 3)',
          ];
        },
      },
    },
  ],
  rules: {
    'no-plan-references': [2, 'always'],
    'subject-case': [2, 'always', 'lower-case'],
    'subject-full-stop': [2, 'never', '.'],
    'header-max-length': [2, 'always', 72],
    'subject-empty': [2, 'never'],
    'type-empty': [2, 'never'],
    ...(REQUIRE_DCO ? { 'signed-off-by': [2, 'always', 'Signed-off-by:'] } : {}),
  },
};
