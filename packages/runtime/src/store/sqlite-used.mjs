// The members of the SQLite module of Node that the store adapter calls. The check tool compares this list with the
// running Node, so removing one of these members in a Node release fails the build. Add a name here when the adapter
// starts to use one.
export const SQLITE_API_USED = Object.freeze([
  'module.DatabaseSync',
  'DatabaseSync.exec',
  'DatabaseSync.prepare',
  'DatabaseSync.close',
  'StatementSync.run',
  'StatementSync.get',
  'StatementSync.all',
]);
