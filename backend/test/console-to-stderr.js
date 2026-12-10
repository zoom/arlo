// Loaded into every test process (--require in package.json's "test").
//
// Node's test runner reads a test file's report from that file's standard
// output. A line printed there right after a report item is read as part of
// the report (seen with Node 22.24): the rest of the file's report is then
// dropped, so tests go missing from the count while the run still passes, or
// the file is reported as failed ("Unable to deserialize cloned data") though
// each of its tests passed. So in a test process what console.log and its
// kin print goes to standard error, and standard output carries the report
// only.
const { Console } = require('node:console');

const toStderr = new Console({ stdout: process.stderr, stderr: process.stderr });
for (const name of ['log', 'info', 'debug', 'dir', 'dirxml', 'table', 'count', 'timeEnd', 'timeLog', 'group', 'groupCollapsed']) {
  console[name] = toStderr[name].bind(toStderr);
}
