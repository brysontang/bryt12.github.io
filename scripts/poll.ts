/**
 * poll.ts - Load and read the weekly poll
 *
 * Questions go straight into D1 and never into this (public) repo, so an upcoming
 * one can't leak. The API worker serves a question only once its start has passed.
 *
 *   npm run poll -- add "Question?" "Answer A" "Answer B"
 *   npm run poll -- load questions.txt     one per line: Question? | Answer A | Answer B
 *   npm run poll -- list                   the schedule, queued questions included
 *   npm run poll -- results [id]           one poll's votes (default: the open one)
 *
 * Options: --start YYYY-MM-DD   open the (first) new question on that day, 00:00 UTC
 *          --local              use the local dev database instead of production
 *
 * Scheduling: the first question opens right away. Each one after opens on the first
 * Monday 00:00 UTC at least a week after the one before it, or right away if that
 * moment has already gone by (the queue ran dry). A question stays open until the
 * next one opens.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKERS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'workers');
const DATABASE = 'brysontang-guestbook';
const DAY = 24 * 3600 * 1000;

interface Poll {
  id: number;
  question: string;
  choice_a: string;
  choice_b: string;
  starts_at: string;
  votes?: number;
}

interface Question {
  question: string;
  a: string;
  b: string;
}

const args = process.argv.slice(2);
const local = takeFlag('--local');
const startArg = takeOption('--start');
const [command, ...rest] = args;

function takeFlag(name: string): boolean {
  const index = args.indexOf(name);
  if (index === -1) return false;
  args.splice(index, 1);
  return true;
}

function takeOption(name: string): string | null {
  const index = args.indexOf(name);
  if (index === -1) return null;
  const [, value] = args.splice(index, 2);
  if (!value) fail(`${name} needs a value`);
  return value;
}

function fail(message: string): never {
  console.error(`poll: ${message}`);
  process.exit(1);
}

// Runs one SQL statement through wrangler and returns its rows
function sql<T = Record<string, unknown>>(statement: string): T[] {
  const out = execFileSync(
    'npx',
    [
      'wrangler',
      'd1',
      'execute',
      DATABASE,
      local ? '--local' : '--remote',
      '--json',
      '--command',
      statement,
    ],
    { cwd: WORKERS_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  return JSON.parse(out.slice(out.indexOf('[')))[0].results as T[];
}

const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

function mondayOnOrAfter(ms: number): number {
  const date = new Date(ms);
  let day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  if (day < ms) day += DAY;
  while (new Date(day).getUTCDay() !== 1) day += DAY;
  return day;
}

function nextStart(lastStart: number | null, now: number): number {
  if (lastStart === null) return now;
  const monday = mondayOnOrAfter(lastStart + 7 * DAY);
  return monday <= now ? now : monday;
}

function check({ question, a, b }: Question): string | null {
  if (!question || !a || !b) return 'needs a question and two answers';
  if (question.length > 200) return 'question is over 200 characters';
  if (a.length > 40 || b.length > 40) return 'answers are capped at 40 characters';
  if (a.toLowerCase() === b.toLowerCase()) return 'the two answers are the same';
  // Votes come in as "a" or "b", or as the answer's own text
  if (a.toLowerCase() === 'b' || b.toLowerCase() === 'a') {
    return 'answer A can\'t be "b" and answer B can\'t be "a"';
  }
  return null;
}

function addQuestions(questions: Question[]) {
  questions.forEach((q, i) => {
    const problem = check(q);
    if (problem) fail(`question ${i + 1} ("${q.question}"): ${problem}`);
  });

  const now = Date.now();
  const [last] = sql<{ starts_at: string | null }>('SELECT max(starts_at) AS starts_at FROM polls');
  let previous = last?.starts_at ? Date.parse(last.starts_at) : null;

  const rows = questions.map((q, i) => {
    let start = nextStart(previous, now);
    if (i === 0 && startArg) {
      start = Date.parse(startArg.length === 10 ? `${startArg}T00:00:00Z` : startArg);
      if (Number.isNaN(start)) fail(`--start "${startArg}" isn't a date (use YYYY-MM-DD)`);
      if (previous !== null && start <= previous) {
        fail(`--start must come after the last scheduled question (${last.starts_at})`);
      }
    }
    previous = start;
    return { ...q, starts_at: new Date(start).toISOString() };
  });

  const created = new Date(now).toISOString();
  const values = rows
    .map(
      (r) =>
        `(${quote(r.question)}, ${quote(r.a)}, ${quote(r.b)}, ${quote(r.starts_at)}, ${quote(created)})`
    )
    .join(', ');
  sql(`INSERT INTO polls (question, choice_a, choice_b, starts_at, created_at) VALUES ${values}`);

  for (const r of rows) {
    const when = Date.parse(r.starts_at) <= now ? 'open now' : `opens ${day(r.starts_at)}`;
    console.log(`  ${when.padEnd(22)} ${r.question}  [${r.a} / ${r.b}]`);
  }
  console.log(`Added ${rows.length} to ${local ? 'the local database' : 'production'}.`);
}

const day = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;

function list() {
  const polls = sql<Poll>(
    `SELECT p.id, p.question, p.choice_a, p.choice_b, p.starts_at,
            (SELECT count(*) FROM poll_votes v WHERE v.poll_id = p.id) AS votes
     FROM polls p ORDER BY p.starts_at`
  );
  if (!polls.length) return console.log('No questions loaded yet.');

  const now = new Date().toISOString();
  const open = polls.filter((p) => p.starts_at <= now).pop();
  console.log(' id  opens (UTC)       status  votes  question');
  for (const p of polls) {
    const status = p === open ? 'open' : p.starts_at <= now ? 'closed' : 'queued';
    const votes = status === 'queued' ? '-' : String(p.votes);
    console.log(
      `${String(p.id).padStart(3)}  ${day(p.starts_at)}  ${status.padEnd(6)}  ${votes.padStart(5)}  ${p.question}  [${p.choice_a} / ${p.choice_b}]`
    );
  }
  const queued = polls.filter((p) => p.starts_at > now).length;
  console.log(
    `\n${queued} queued${queued ? `, the last opening ${day(polls[polls.length - 1].starts_at)}` : ''}.`
  );
}

function results(id?: string) {
  const where = id
    ? `id = ${Number(id) || fail(`"${id}" isn't a poll id`)}`
    : `starts_at <= ${quote(new Date().toISOString())}`;
  const [poll] = sql<Poll>(
    `SELECT id, question, choice_a, choice_b, starts_at FROM polls WHERE ${where} ORDER BY starts_at DESC LIMIT 1`
  );
  if (!poll) fail(id ? `no poll with id ${id}` : 'no question has opened yet');

  const votes = sql<{ via: string | null; bot: number; choice: string; guess: string; n: number }>(
    `SELECT via, bot, choice, guess, count(*) AS n FROM poll_votes WHERE poll_id = ${poll.id} GROUP BY via, bot, choice, guess`
  );
  const count = (keep: (v: (typeof votes)[number]) => boolean) =>
    votes.filter(keep).reduce((sum, v) => sum + v.n, 0);
  const total = count(() => true);
  const a = count((v) => v.choice === 'a');
  const b = total - a;

  console.log(`#${poll.id}  ${poll.question}  (opened ${day(poll.starts_at)} UTC)\n`);
  const width = Math.max(poll.choice_a.length, poll.choice_b.length, 5);
  const row = (label: string, keep: (v: (typeof votes)[number]) => boolean) =>
    console.log(
      `  ${label.padEnd(10)} ${String(count((v) => keep(v) && v.choice === 'a')).padStart(width)}  ${String(count((v) => keep(v) && v.choice === 'b')).padStart(width)}`
    );
  console.log(
    `  ${''.padEnd(10)} ${poll.choice_a.padStart(width)}  ${poll.choice_b.padStart(width)}`
  );
  row('Everyone', () => true);
  row('People', (v) => !v.bot);
  row('Agents', (v) => Boolean(v.bot));

  const paths = ['url', 'mcp', 'json', 'form']
    .map((via) => `${via} ${count((v) => v.via === via)}`)
    .join(' · ');
  console.log(`\n  By path: ${paths}`);
  if (a !== b) {
    const majority = a > b ? 'a' : 'b';
    const label = majority === 'a' ? poll.choice_a : poll.choice_b;
    console.log(
      `  Guessed the majority ("${label}"): ${count((v) => v.guess === majority)} of ${total}`
    );
  } else if (total) {
    console.log('  Tied, so no guess is ahead.');
  }
}

switch (command) {
  case 'add': {
    const [question, a, b] = rest.map((text) => text.trim());
    addQuestions([{ question, a, b }]);
    break;
  }
  case 'load': {
    if (!rest[0])
      fail('load needs a file: one question per line, "Question? | Answer A | Answer B"');
    const lines = readFileSync(resolve(rest[0]), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    if (!lines.length) fail(`${rest[0]} has no questions in it`);
    addQuestions(
      lines.map((line) => {
        const [question, a, b] = line.split('|').map((part) => part.trim());
        return { question, a, b };
      })
    );
    break;
  }
  case 'list':
    list();
    break;
  case 'results':
    results(rest[0]);
    break;
  default:
    console.log(
      [
        'Usage:',
        '  npm run poll -- add "Question?" "Answer A" "Answer B"',
        '  npm run poll -- load questions.txt     one per line: Question? | Answer A | Answer B',
        '  npm run poll -- list                   the schedule, queued questions included',
        "  npm run poll -- results [id]           one poll's votes (default: the open one)",
        'Options: --start YYYY-MM-DD, --local',
      ].join('\n')
    );
}
