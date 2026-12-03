#!/usr/bin/env node
/**
 * Which model picks Arlo's tools correctly?
 *
 *   node scripts/agent-eval.js [--models a,b,c] [--runs 2] [--delay-ms 3000] [--verbose]
 *
 * Asks each model every case in agent-eval-cases.json (synthetic requests, no
 * meeting text) `--runs` times and prints, per model: how often it picked the
 * right tool, how often the arguments were right, the median time, and what
 * failed. Only the named model is asked each time (no fallback), so a number
 * belongs to one model.
 *
 * This calls OpenRouter: it needs AI_ENABLED=true and OPENROUTER_API_KEY, and
 * tests only models in OPENROUTER_MODELS. The key is never printed. Free
 * models are rate limited per minute and per day, and every case is asked
 * --runs times per model (the first line printed gives the count), so name one
 * or two models at a time with --models when the daily limit is small. A model
 * that is rate limited five times in a row is stopped.
 *
 * While it runs, progress goes to stderr and the table to stdout, so
 * `> result.txt` keeps only the table. In a terminal one line per model is
 * rewritten in place; piped, a line is written every 10 requests. --verbose
 * writes one line per request instead: the case number, tool names and a
 * failure code, never the key (the cases are made up, so there is no meeting
 * text to show). Ctrl-C prints the table for what was answered so far and
 * exits with 130.
 *
 * A tool that a deployment turns on with a setting is tested too: the table
 * given to the models has open_issue also when GITHUB_DEFAULT_REPO is not set (a
 * line says so; the repository is never part of what a model is given). A case
 * that needs a tool the table does not have is left out, and that is printed.
 *
 * A case: { kind, said, expectTool, expectArgs?, context? }
 *   expectTool  a tool name or 'none', or a list when more than one is right
 *   expectArgs  { <argument>: { equals?: string | boolean | number, includes?: string[], excludes?: string[] } },
 *               text compared without regard to case, yes or no as such;
 *               checked when a tool was picked
 *   context     lines of a made-up meeting. Not given to the model any more: the
 *               model that picks a tool gets the request alone, as on the server
 *               (services/agent/agent.js), so these lines cannot steer it
 */
const path = require('node:path');

const RATE_LIMIT_STOP = 5;

const lower = (value) => String(value).toLowerCase();

/** Whether one argument is what the case expects. */
function argumentMatches(value, rule) {
  if (rule === null || typeof rule !== 'object') return false;
  // Yes or no: the same boolean, never a word for it
  if (typeof rule.equals === 'boolean') return value === rule.equals;
  // A number: the same number, never text that reads like it
  if (typeof rule.equals === 'number') return value === rule.equals;
  if (typeof value !== 'string') return false;
  const got = lower(value).trim();
  if (typeof rule.equals === 'string' && got !== lower(rule.equals).trim()) return false;
  if (Array.isArray(rule.includes) && !rule.includes.every((part) => got.includes(lower(part)))) return false;
  if (Array.isArray(rule.excludes) && rule.excludes.some((part) => got.includes(lower(part)))) return false;
  return true;
}

/**
 * Score one answer ({ tool, args } or { tool: 'none' }) against its case.
 * The arguments are checked only when the case names some and a right tool
 * (not 'none') was picked.
 */
function scoreCase(testCase, result) {
  const picked = result !== null && typeof result === 'object' && typeof result.tool === 'string' ? result.tool : null;
  const toolCorrect = picked !== null && [].concat(testCase.expectTool).includes(picked);
  const expectArgs = testCase.expectArgs;
  const argsChecked = toolCorrect && picked !== 'none' && expectArgs !== null && typeof expectArgs === 'object';
  const args = result !== null && typeof result === 'object' && result.args !== null && typeof result.args === 'object' ? result.args : {};
  const argsCorrect = argsChecked && Object.keys(expectArgs).every((key) => (
    // An argument of another tool the case allows is not asked about
    Object.prototype.hasOwnProperty.call(args, key) && argumentMatches(args[key], expectArgs[key])
  ));
  return { toolCorrect, argsChecked, argsCorrect };
}

const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** One model's numbers from its rows ({ toolCorrect, argsChecked, argsCorrect, ms } or { failed: code }). */
function summarize(rows) {
  const answered = rows.filter((row) => !row.failed);
  const checked = answered.filter((row) => row.argsChecked);
  const failures = {};
  for (const row of rows) {
    if (row.failed) failures[row.failed] = (failures[row.failed] || 0) + 1;
  }
  return {
    attempts: rows.length,
    answered: answered.length,
    toolPct: percent(answered.filter((row) => row.toolCorrect).length, answered.length),
    argsPct: percent(checked.filter((row) => row.argsCorrect).length, checked.length),
    medianMs: median(answered.map((row) => row.ms)),
    failures,
  };
}

/** --name value pairs. Returns null for anything it does not know. */
function readFlags(argv) {
  const flags = { models: null, runs: 2, delayMs: 3000, verbose: false };
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--verbose') {
      flags.verbose = true;
      i -= 1;
      continue;
    }
    const value = argv[i + 1];
    if (typeof value !== 'string') return null;
    if (argv[i] === '--models') {
      flags.models = value.split(',').map((one) => one.trim()).filter(Boolean);
    } else if (argv[i] === '--runs' && /^[1-5]$/.test(value)) {
      flags.runs = Number(value);
    } else if (argv[i] === '--delay-ms' && /^\d{1,5}$/.test(value)) {
      flags.delayMs = Number(value);
    } else {
      return null;
    }
  }
  return flags;
}

const cell = (value, width) => String(value).padEnd(width);
const shown = (value, unit = '') => (value === null ? '-' : `${value}${unit}`);
/** A failure code as a short word: never an error's message. */
const codeOf = (error) => (error && typeof error.code === 'string' && /^[a-z_]{1,30}$/.test(error.code) ? error.code : 'error');

const TOOL_NAME = /^[a-z_]{1,40}$/;
const toolWord = (name) => (typeof name === 'string' && TOOL_NAME.test(name) ? name : 'nothing');

function leftText(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 60000) return 'under a minute left';
  return `about ${Math.round(ms / 60000)} min left`;
}

/** One model's state as a line: `model  37/210  run 1/2  right 31  missed 4  failed 2  about 6 min left`. */
function progressLine(event) {
  const parts = [
    event.model, `${event.done}/${event.total}`, `run ${event.run}/${event.runs}`,
    `right ${event.right}`, `missed ${event.missed}`, `failed ${event.failed}`,
  ];
  const left = event.end ? '' : leftText(event.leftMs);
  if (left) parts.push(left);
  return parts.join('  ');
}

/** One request as a line: the case number, tool names and a code. Nothing a model wrote beyond a tool's name. */
function requestLine(last) {
  if (last.outcome === 'right') return `#${last.number} right ${last.ms} ms`;
  if (last.outcome === 'failed') return `#${last.number} failed ${last.code}`;
  if (last.outcome === 'arguments') return `#${last.number} picked ${toolWord(last.picked)}, arguments wrong`;
  const expected = [].concat(last.expected).filter((name) => TOOL_NAME.test(name)).join(' or ');
  return `#${last.number} picked ${toolWord(last.picked)}, expected ${expected}`;
}

/**
 * What `main` calls after every request and at each model's end, as text for
 * `write` (stderr). In a terminal one line per model is rewritten in place and
 * stays when the model is done; elsewhere a plain line every 10 requests and
 * at each model's end; with `verbose` a line per request.
 */
function createProgress({
  write, isTTY = false, verbose = false, columns = null,
}) {
  return (event) => {
    if (verbose) {
      if (event.end) write(`${progressLine(event)}\n`);
      else if (event.last) write(`${requestLine(event.last)}\n`);
      return;
    }
    if (isTTY) {
      // Cut to the terminal's width: a wrapped line cannot be rewritten in place
      const width = Number.isInteger(columns) && columns > 20 ? columns - 1 : 200;
      write(`\r\x1b[2K${progressLine(event).slice(0, width)}${event.end ? '\n' : ''}`);
      return;
    }
    if (event.end || (event.done % 10 === 0 && event.done < event.total)) write(`${progressLine(event)}\n`);
  };
}

const NEVER = new Promise(() => {});
const INTERRUPTED = Symbol('interrupted');

/**
 * Run the evaluation. Everything it touches is passed in, so tests run it
 * without the network. Returns the process exit code.
 *
 * `progress` is called after every request and once when a model is done
 * (`end: true`) with the model, how many of its requests are done, the run and
 * the counts so far. `interrupt` is a promise that resolves when the run is to
 * stop (Ctrl-C): the request or wait under way is left, the table is printed
 * for what was answered, and the exit code is 130.
 */
async function main({
  argv, config, cases, chooseTool, tools, validateToolCall, log, wait, now = Date.now,
  progress = () => {}, interrupt = NEVER,
}) {
  const flags = readFlags(argv);
  if (!flags) {
    log('Usage: node scripts/agent-eval.js [--models a,b,c] [--runs 1-5] [--delay-ms 0-99999] [--verbose]');
    return 1;
  }
  if (config.aiEnabled !== true) {
    log('AI is disabled: set AI_ENABLED=true to run this.');
    return 1;
  }
  if (!config.openrouterApiKey) {
    log('No OpenRouter key: set OPENROUTER_API_KEY to run this (the key is never printed).');
    return 1;
  }
  const allowed = Array.isArray(config.allowedOpenRouterModels) ? config.allowedOpenRouterModels : [];
  const models = flags.models ? flags.models.filter((model) => allowed.includes(model)) : [...allowed];
  if (models.length === 0) {
    log('No model to test: --models must name models listed in OPENROUTER_MODELS (free models only).');
    return 1;
  }

  // A case that can only be right with a tool this table does not have (one a
  // deployment turns on with a setting) says nothing about a model: left out
  const offered = new Set((Array.isArray(tools) ? tools : []).map((tool) => tool && tool.name));
  const needs = (testCase) => [].concat(testCase.expectTool).filter((name) => name !== 'none');
  const missing = (testCase) => needs(testCase).length > 0 && needs(testCase).every((name) => !offered.has(name));
  const skipped = cases.filter(missing);
  if (skipped.length > 0) {
    const names = [...new Set(skipped.flatMap(needs))].filter((name) => /^[a-z_]{1,40}$/.test(name));
    log(`${skipped.length} case(s) skipped: they need a tool that is not in this table (${names.join(', ')}).`);
  }

  log(`${cases.length - skipped.length} cases x ${flags.runs} run(s) for ${models.length} model(s), ${flags.delayMs} ms between requests.`);
  const total = (cases.length - skipped.length) * flags.runs;
  let interrupted = false;
  const whenInterrupted = interrupt.then(() => { interrupted = true; return INTERRUPTED; });
  const report = (event) => {
    // The display failing must not end a run that costs requests
    try { progress(event); } catch { /* nothing to show it on */ }
  };
  const results = [];
  for (const model of models) {
    if (interrupted) break;
    const rows = [];
    const missed = [];
    const counts = { right: 0, missed: 0, failed: 0 };
    const modelStarted = now();
    let reachedRun = 1;
    let limitedInARow = 0;
    let stopped = false;
    const state = (extra) => ({
      model, done: rows.length, total, run: reachedRun, runs: flags.runs, ...counts, ...extra,
    });
    for (let run = 0; run < flags.runs && !stopped && !interrupted; run += 1) {
      reachedRun = run + 1;
      for (let index = 0; index < cases.length && !stopped && !interrupted; index += 1) {
        const testCase = cases[index];
        if (missing(testCase)) continue;
        const started = now();
        let last;
        try {
          let result = await Promise.race([chooseTool({
            request: testCase.said, tools, model, fallback: false,
          }), whenInterrupted]);
          // Stopped while this request was under way: it is not counted
          if (result === INTERRUPTED) break;
          // As the server will: a call that fails the tool table's check is no call
          if (result && result.tool !== 'none' && validateToolCall) {
            const checked = validateToolCall(result.tool, result.args);
            result = checked.ok ? { tool: result.tool, args: checked.args } : { tool: 'none' };
          }
          const score = scoreCase(testCase, result);
          const ms = now() - started;
          rows.push({ ...score, ms });
          const picked = result && typeof result.tool === 'string' ? result.tool : 'nothing';
          if (!score.toolCorrect || (score.argsChecked && !score.argsCorrect)) {
            missed.push(`#${index + 1} ${score.toolCorrect ? 'arguments' : `picked ${picked}`}`);
            counts.missed += 1;
            last = {
              number: index + 1, outcome: score.toolCorrect ? 'arguments' : 'tool', picked, expected: testCase.expectTool,
            };
          } else {
            counts.right += 1;
            last = { number: index + 1, outcome: 'right', ms };
          }
          limitedInARow = 0;
        } catch (error) {
          const code = codeOf(error);
          rows.push({ failed: code });
          counts.failed += 1;
          last = { number: index + 1, outcome: 'failed', code };
          limitedInARow = code === 'rate_limited' ? limitedInARow + 1 : 0;
          if (limitedInARow >= RATE_LIMIT_STOP) stopped = true;
        }
        // The time left: the mean time per request so far, the delay after each included
        const leftMs = Math.round(((now() - modelStarted + flags.delayMs) / rows.length) * (total - rows.length));
        report(state({ last, leftMs }));
        if (!stopped && !interrupted) await Promise.race([wait(flags.delayMs), whenInterrupted]);
      }
    }
    report(state({ end: true }));
    if (stopped) log(`${model}: rate limited ${RATE_LIMIT_STOP} times in a row, stopped after ${rows.length} request(s). Try it again later, alone, with --models.`);
    results.push({ model, summary: summarize(rows), missed });
  }

  const width = Math.max(5, ...models.map((model) => model.length)) + 2;
  log('');
  log(`${cell('model', width)}${cell('tool', 9)}${cell('args', 9)}${cell('median', 10)}${cell('answered', 10)}failures`);
  for (const { model, summary } of results) {
    const failures = Object.entries(summary.failures).map(([code, count]) => `${code}: ${count}`).join(', ') || 'none';
    log(`${cell(model, width)}${cell(shown(summary.toolPct, '%'), 9)}${cell(shown(summary.argsPct, '%'), 9)}${cell(shown(summary.medianMs, ' ms'), 10)}${cell(`${summary.answered}/${summary.attempts}`, 10)}${failures}`);
  }
  for (const { model, missed } of results) {
    if (missed.length > 0) log(`\n${model} missed (case number in agent-eval-cases.json): ${missed.join('; ')}`);
  }
  if (interrupted) {
    log('\nStopped before the end: the table is what was answered until then.');
    return 130;
  }
  log('\nPick the model with the best tool % at a median under 4000 ms and set AGENT_MODEL to it. Under 85%: decide before going on.');
  return 0;
}

module.exports = {
  main, scoreCase, summarize, readFlags, createProgress,
};

if (require.main === module) {
  /* eslint-disable global-require */
  const config = require('../src/config');
  const { chooseTool } = require('../src/services/openrouter');
  const { listTools, validateToolCall, githubRepo } = require('../src/services/agent/tools');
  const cases = require(path.join(__dirname, 'agent-eval-cases.json'));
  /* eslint-enable global-require */
  // The client's own failure lines (model and status) would bury the table
  // and the progress line, which is written to stderr directly
  console.error = () => {};
  console.warn = () => {};
  const log = (line) => process.stdout.write(`${line}\n`);
  const argv = process.argv.slice(2);
  const progress = createProgress({
    write: (text) => { process.stderr.write(text); },
    isTTY: process.stderr.isTTY === true,
    columns: process.stderr.columns,
    verbose: argv.includes('--verbose'),
  });
  // The first Ctrl-C ends the run with the table; a second one ends the process as usual
  const interrupt = new Promise((resolve) => { process.once('SIGINT', resolve); });
  // open_issue is in the table only with a GitHub repository, and the three
  // GitHub tools only when people can connect GitHub. Which repository makes
  // no difference to a model (it is in nothing a model is given), so a
  // stand-in puts them all in the table for this run. Nothing calls GitHub
  const repo = githubRepo();
  // zoom_save_notes is in the table only with ZOOM_MCP_ENABLED: on for this
  // run, so a model is tested on it too. Nothing calls Zoom
  const toolOptions = { githubRepo: repo === null ? 'stand-in/stand-in' : repo, githubConnect: true, zoomDocs: true };
  if (repo === null) log('GITHUB_DEFAULT_REPO is not set: the issue tools are tested all the same, with a stand-in repository that no model sees.');
  main({
    argv,
    config,
    cases,
    chooseTool,
    tools: listTools(toolOptions),
    validateToolCall: (name, args) => validateToolCall(name, args, toolOptions),
    log,
    wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    progress,
    interrupt,
  }).then((code) => process.exit(code), () => {
    process.stdout.write('The evaluation stopped on an unexpected error.\n');
    process.exit(1);
  });
}
