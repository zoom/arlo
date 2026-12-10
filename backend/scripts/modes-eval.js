#!/usr/bin/env node
/**
 * Which model fills each kind of meeting's notes?
 *
 *   node scripts/modes-eval.js [--models a,b] [--modes sales,legal] [--delay-ms 3000]
 *
 * For every vertical mode (services/modes) and every model in
 * OPENROUTER_MODELS, a made-up meeting is written up twice, the way the notes
 * engine does it (services/notesEngine.js): first from its first half, then
 * again from those notes and its second half. Printed per mode and model:
 * how many of the profile's sections were filled after each pass, whether a
 * section filled in the first pass was lost in the second, whether both
 * answers were usable, and the time taken. Only the named model is asked each
 * time (no fallback), so a number belongs to one model.
 *
 * This calls OpenRouter (two calls per mode and model): it needs
 * AI_ENABLED=true. Free models are rate limited per minute and per day: name
 * one or two with --models when the daily limit is small. The meetings are
 * invented here, with invented names; nothing of a real meeting is read.
 * Counts and failure codes are printed, never what a model wrote, and never
 * the key.
 *
 * Exit code 1 when a model leaves more than one of a mode's sections empty
 * after the second pass, loses a section, or fails; 0 otherwise.
 */
const TRANSCRIPTS = {
  sales: [
    'Dana: Thanks for making time, Priya. You said the reporting exports are the main pain right now.',
    'Priya: Yes. Our finance team waits about forty minutes for the monthly export, and it fails on big accounts.',
    'Priya: We also need single sign-on before security will approve any new vendor.',
    'Dana: Understood. Who signs off on a purchase like this?',
    'Priya: I recommend, but our CFO, Marcus Lee, decides. Anything above fifty thousand a year goes to him.',
    'Dana: And is there budget set aside this year?',
    'Priya: About sixty thousand for the year, already approved for tooling.',
    'Priya: We want to be live before the end of March, because the audit starts in April.',
    'Dana: Are you looking at anyone else?',
    'Priya: Northwind Analytics gave us a demo. Their exports are fast but they have no audit log.',
    'Priya: We also considered building it ourselves, but we do not have the engineers.',
    'Dana: I will send you our security whitepaper and the single sign-on setup guide today.',
    'Priya: Good. I will get Marcus on a call next week.',
    'Dana: I can also set up a trial workspace with your largest account loaded, by Thursday.',
    'Priya: That would help. I will send you a sample export file tomorrow.',
    'Dana: Then let us meet again next Wednesday at ten with Marcus to go through pricing.',
    'Priya: Agreed. Wednesday at ten.',
  ],
  healthcare: [
    'Dr. Osei: Good morning, Mr. Alvarez. What brings you in today?',
    'Mr. Alvarez: I have had a cough for about two weeks, and it gets worse at night.',
    'Mr. Alvarez: Since Monday I have also been short of breath when I climb stairs.',
    'Dr. Osei: Any fever or chest pain?',
    'Mr. Alvarez: A slight fever on the weekend, no chest pain. I had asthma as a child.',
    'Dr. Osei: Do you smoke?',
    'Mr. Alvarez: I stopped five years ago.',
    'Dr. Osei: Your temperature is 37.4, your oxygen saturation is 96 percent, and your pulse is 88.',
    'Dr. Osei: I hear wheezing on both sides when you breathe out, and no crackles.',
    'Dr. Osei: This looks like a flare of your asthma after a viral infection. I do not think it is pneumonia.',
    'Dr. Osei: I am prescribing a salbutamol inhaler, two puffs when you need it, up to four times a day.',
    'Dr. Osei: And an inhaled steroid twice a day for four weeks.',
    'Dr. Osei: I would also like a chest X-ray this week, to be sure.',
    'Mr. Alvarez: All right. Should I stay home from work?',
    'Dr. Osei: Rest for two or three days. Come back in two weeks so I can listen to your chest again.',
    'Dr. Osei: If the shortness of breath gets worse or the fever goes above 38.5, come in the same day.',
    'Mr. Alvarez: I will. Thank you.',
  ],
  interviewing: [
    'Lena: Thanks for joining, Tomas. This is for the senior backend engineer role on the payments team.',
    'Tomas: Thanks. I have spent six years on backend systems, the last three at a logistics company.',
    'Lena: Tell me about a system you designed from the start.',
    'Tomas: I designed our shipment tracking service. It takes about two thousand events a second.',
    'Tomas: I chose an event log with idempotent consumers, because we had duplicate deliveries before.',
    'Lena: How did you test it?',
    'Tomas: Contract tests between services, and we replayed a day of production events in staging before each release.',
    'Lena: Tell me about an outage you were part of.',
    'Tomas: A migration I wrote locked a table for eleven minutes. I rolled it back, wrote the review, and we now run migrations in batches.',
    'Lena: How do you handle disagreement in a design review?',
    'Tomas: I try to, well, talk it through. It depends on the situation.',
    'Lena: Have you worked with payment card data or compliance rules?',
    'Tomas: Not directly, no.',
    'Lena: What questions do you have for us?',
    'Tomas: How is the on-call rotation set up, and how large is the team?',
    'Lena: The team is seven people. I will have to come back to you on the on-call rotation.',
    'Lena: We did not get to the coding exercise today, so that will be the next round.',
  ],
  support: [
    'Agent Kim: Thank you for calling. This is Kim. Who am I speaking with?',
    'Rosa: Rosa Marin, from Harbor Dental. Our appointment reminders stopped going out.',
    'Rosa: It started on Tuesday morning. Patients are missing appointments because of it.',
    'Agent Kim: I am sorry about that. Are both text and email reminders affected?',
    'Rosa: Only the text messages. Email still works.',
    'Rosa: I already turned the reminders off and on again yesterday, and nothing changed.',
    'Agent Kim: Let me look. I see your sending number was flagged by the carrier on Tuesday.',
    'Agent Kim: I am sending a test message to your phone now. Did it arrive?',
    'Rosa: No, nothing.',
    'Agent Kim: I have switched your account to a new sending number. I am sending another test.',
    'Rosa: That one arrived.',
    'Agent Kim: Good. Reminders will go out again from now on with the new number.',
    'Rosa: What about the reminders that were not sent this week?',
    'Agent Kim: I cannot resend those from here. I will ask our messaging team to resend the ones for tomorrow and Friday.',
    'Agent Kim: I will email you by five today to confirm that it was done.',
    'Rosa: Please do. I will tell the front desk to call tomorrow\'s patients in the meantime.',
    'Agent Kim: Thank you, Rosa.',
  ],
  legal: [
    'Ms. Hart: This is a call on the Brightline supply agreement. With me is Mr. Chen for Brightline.',
    'Mr. Chen: Thank you. We signed the master supply agreement on the third of February 2025.',
    'Mr. Chen: The supplier delivered the second shipment nineteen days late, on the twenty-second of September.',
    'Ms. Hart: What does the agreement say about late delivery?',
    'Mr. Chen: Clause 8.2 gives liquidated damages of one percent of the order value per week of delay.',
    'Mr. Chen: The order value was four hundred thousand dollars.',
    'Ms. Hart: Did the supplier give notice of the delay?',
    'Mr. Chen: They sent an email on the first of September. They call it a force majeure event under clause 14.',
    'Ms. Hart: Do we have that email, and the purchase order?',
    'Mr. Chen: We have purchase order 7731. I am not sure the email was kept.',
    'Ms. Hart: Does clause 14 require written notice within a set number of days?',
    'Mr. Chen: I do not know. I would have to read it again.',
    'Ms. Hart: And was Exhibit B, the delivery schedule, ever amended?',
    'Mr. Chen: I believe there was an amendment in June, but I need to check whether it was signed.',
    'Ms. Hart: Then I will review clause 14 and the notice requirement this week.',
    'Mr. Chen: I will look for the first of September email and the June amendment and send them by Friday.',
    'Ms. Hart: Good. We will speak again on Monday.',
  ],
};

const csv = (value) => (typeof value === 'string' ? value.split(',').map((one) => one.trim()).filter((one) => one.length > 0) : null);

/** The flags, or null when the arguments are not understood. */
function readFlags(argv) {
  const flags = { models: null, modes: null, delayMs: 3000 };
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i + 1];
    if (argv[i] === '--models' && csv(value)) flags.models = csv(value);
    else if (argv[i] === '--modes' && csv(value)) flags.modes = csv(value);
    else if (argv[i] === '--delay-ms' && /^\d{1,5}$/.test(value ?? '')) flags.delayMs = Number(value);
    else return null;
    i += 1;
  }
  return flags;
}

const codeOf = (error) => (error && typeof error.code === 'string' && /^[a-z_]{1,30}$/.test(error.code) ? error.code : 'error');
const filled = (notes) => new Set(notes.sections.map((one) => one.key));
/** The notes so far as the engine hands them to the writer: the profile's keys. */
const soFar = (notes) => Object.fromEntries(notes.sections.map((one) => [one.key, one.kind === 'text' ? one.text : one.lines]));

/**
 * One mode written up by one model, in two passes. Counts and a failure code
 * only: nothing a model wrote is in the result.
 */
async function runOne({ profile, model, lines, generate, validNotes, wait, delayMs, now }) {
  const result = { mode: profile.id, model, of: profile.sections.length, first: 0, second: 0, lost: 0, ms: 0, failed: null };
  const half = Math.ceil(lines.length / 2);
  const started = now();
  try {
    const one = validNotes(await generate({ previous: null, lines: lines.slice(0, half), model, profile, fallback: false }), profile);
    if (!one) throw Object.assign(new Error('not notes'), { code: 'bad_answer' });
    result.first = one.sections.length;
    await wait(delayMs);
    const two = validNotes(await generate({ previous: soFar(one), lines: lines.slice(half), model, profile, fallback: false }), profile);
    if (!two) throw Object.assign(new Error('not notes'), { code: 'bad_answer' });
    result.second = two.sections.length;
    const kept = filled(two);
    result.lost = [...filled(one)].filter((key) => !kept.has(key)).length;
  } catch (error) {
    result.failed = codeOf(error);
  }
  result.ms = now() - started;
  return result;
}

const passed = (row) => row.failed === null && row.lost === 0 && row.second >= row.of - 1;

/** Run everything and print the table. Returns the process exit code. Everything it needs is passed in. */
async function main({
  argv, config, profiles, transcripts = TRANSCRIPTS, generate, validNotes, log, wait, now = Date.now,
}) {
  const flags = readFlags(argv);
  if (!flags) {
    log('Usage: node scripts/modes-eval.js [--models a,b] [--modes sales,legal] [--delay-ms 0-99999]');
    return 1;
  }
  if (config.aiEnabled !== true) {
    log('AI is disabled: set AI_ENABLED=true to run this.');
    return 1;
  }
  const allowed = Array.isArray(config.allowedOpenRouterModels) ? config.allowedOpenRouterModels : [];
  const models = flags.models ? flags.models.filter((model) => allowed.includes(model)) : [...allowed];
  if (models.length === 0) {
    log('No model to test: --models must name models listed in OPENROUTER_MODELS.');
    return 1;
  }
  const chosen = profiles.filter((profile) => profile.id !== 'general'
    && Object.prototype.hasOwnProperty.call(transcripts, profile.id)
    && (flags.modes === null || flags.modes.includes(profile.id)));
  if (chosen.length === 0) {
    log('No mode to test: --modes must name vertical modes (sales, healthcare, interviewing, support, legal).');
    return 1;
  }
  log(`${chosen.length} mode(s) x ${models.length} model(s): ${chosen.length * models.length * 2} model calls.`);
  const rows = [];
  for (const model of models) {
    for (const profile of chosen) {
      rows.push(await runOne({
        profile, model, lines: transcripts[profile.id], generate, validNotes, wait, delayMs: flags.delayMs, now,
      }));
      await wait(flags.delayMs);
    }
  }
  const width = Math.max(5, ...rows.map((row) => row.model.length));
  log('');
  log(`${'mode'.padEnd(13)} ${'model'.padEnd(width)}  first  second  lost  seconds  result`);
  for (const row of rows) {
    const result = row.failed !== null ? `failed (${row.failed})` : (passed(row) ? 'ok' : 'thin');
    log(`${row.mode.padEnd(13)} ${row.model.padEnd(width)}  ${`${row.first}/${row.of}`.padEnd(5)}  ${`${row.second}/${row.of}`.padEnd(6)}  ${String(row.lost).padEnd(4)}  ${(row.ms / 1000).toFixed(1).padEnd(7)}  ${result}`);
  }
  log('');
  for (const model of models) {
    const own = rows.filter((row) => row.model === model);
    log(`${model}: ${own.filter(passed).length} of ${own.length} modes ok`);
  }
  return rows.every(passed) ? 0 : 1;
}

module.exports = { main, readFlags, runOne, TRANSCRIPTS };

if (require.main === module) {
  /* eslint-disable global-require */
  const config = require('../src/config');
  const { MODES } = require('../src/services/modes');
  const { generateLiveNotes } = require('../src/services/openrouter');
  const { validNotes } = require('../src/services/notesEngine');
  /* eslint-enable global-require */
  // The model call logs its own failures; only this script's lines are printed
  console.error = () => {};
  console.warn = () => {};
  console.log = () => {};
  const log = (line) => process.stdout.write(`${line}\n`);
  main({
    argv: process.argv.slice(2),
    config,
    profiles: MODES,
    generate: generateLiveNotes,
    validNotes,
    log,
    wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  }).then((code) => process.exit(code), () => {
    process.stdout.write('The evaluation stopped on an unexpected error.\n');
    process.exit(1);
  });
}
