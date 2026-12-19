/**
 * HTML for the weekly poll. Shared by the page's script (src/pages/poll.astro) and by
 * the Pages middleware (functions/_middleware.js), which renders it in for readers
 * without JS. Strings in, strings out: no DOM, so it runs in both places.
 *
 * Shapes come from the API worker (workers/src/index.js):
 *   poll    { id, question, choices: { a, b }, opened_at, closes_at | closed_at, votes }
 *   results { votes, a, b, people: { a, b }, agents: { a, b }, majority, guessed_majority }
 */

export const POLL_API = 'https://api.brysontang.com/api/poll';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** "Dec 28, 2026", in UTC so the server and the browser agree */
export function formatDay(iso) {
  const date = new Date(iso);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

export function countVotes(n) {
  return `${n} ${n === 1 ? 'vote' : 'votes'}`;
}

/** Whole-number share of answer a; b gets the rest, so the two always total 100 */
export function shareOfA(a, b) {
  return a + b ? Math.round((a / (a + b)) * 100) : 0;
}

export function renderNoPoll() {
  return '<p class="mono poll-note">No question is open right now. Check back soon.</p>';
}

function radio(name, key, label) {
  return `<label class="poll-option"><input type="radio" name="${name}" value="${key}" required /> ${escapeHtml(label)}</label>`;
}

/** The open question as a form. Posts to the API as-is with JS off. */
export function renderPollForm(poll) {
  const { a, b } = poll.choices;
  const closes = poll.closes_at
    ? `Open until ${formatDay(poll.closes_at)}, when the next question arrives.`
    : 'Open until the next question arrives.';
  return `
    <p class="poll-question">${escapeHtml(poll.question)}</p>
    <form id="poll-form" method="POST" action="${POLL_API}/vote">
      <fieldset class="poll-set">
        <legend class="mono">Your answer</legend>
        ${radio('choice', 'a', a)}
        ${radio('choice', 'b', b)}
      </fieldset>
      <fieldset class="poll-set">
        <legend class="mono">What will most visitors say?</legend>
        ${radio('guess', 'a', a)}
        ${radio('guess', 'b', b)}
      </fieldset>
      <label class="poll-option poll-bot mono"><input type="checkbox" name="bot" value="1" /> I'm a bot</label>
      <button type="submit" class="enter-btn" style="font-size: 0.9rem;">[ Vote ]</button>
    </form>
    <p class="mono poll-note">${countVotes(poll.votes || 0)} so far. The tally shows once you vote. ${closes}</p>
  `;
}

// One row of the results table: a thin split bar with its figures beside it
function resultRow(label, counts, choices) {
  const total = counts.a + counts.b;
  if (!total) {
    return `
      <tr>
        <th scope="row">${label}</th>
        <td><div class="poll-bar poll-bar-empty"></div></td>
        <td colspan="2" class="poll-empty">no votes</td>
        <td>0</td>
      </tr>`;
  }
  const a = shareOfA(counts.a, counts.b);
  const b = 100 - a;
  const segment = (key, share, count) =>
    share
      ? `<span class="poll-seg poll-${key}" style="width: ${share}%" title="${escapeHtml(choices[key])}: ${count} of ${total} (${share}%)"></span>`
      : '';
  return `
      <tr>
        <th scope="row">${label}</th>
        <td><div class="poll-bar" role="img" aria-label="${escapeHtml(choices.a)} ${a}%, ${escapeHtml(choices.b)} ${b}%">${segment('a', a, counts.a)}${segment('b', b, counts.b)}</div></td>
        <td>${a}%</td>
        <td>${b}%</td>
        <td>${total}</td>
      </tr>`;
}

/**
 * The tally as a table: everyone, then people and agents apart.
 * yourVote adds how this visitor's answer and guess are doing; closed changes the tense.
 */
export function renderResults(poll, results, { yourVote = null, closed = false } = {}) {
  const { choices } = poll;
  const name = (key) => `&ldquo;${escapeHtml(choices[key])}&rdquo;`;

  let yours = '';
  if (yourVote) {
    const standing = !results.majority
      ? `It's tied so far.`
      : `Your guess is ${results.majority === yourVote.guess ? 'ahead' : 'behind'} so far.`;
    yours = `<p class="mono poll-yours">You said ${name(yourVote.choice)} and guessed most would say ${name(yourVote.guess)}. ${standing}</p>`;
  }

  let guessed = '';
  if (results.votes) {
    guessed = results.majority
      ? `${results.guessed_majority} of ${results.votes} guessed the majority, ${name(results.majority)}.`
      : closed
        ? 'A tie, so no guess won.'
        : '';
  }

  return `
    ${yours}
    <table class="poll-table mono">
      <thead>
        <tr>
          <td></td>
          <td></td>
          <th scope="col"><i class="poll-swatch poll-a"></i>${escapeHtml(choices.a)}</th>
          <th scope="col"><i class="poll-swatch poll-b"></i>${escapeHtml(choices.b)}</th>
          <th scope="col">Votes</th>
        </tr>
      </thead>
      <tbody>
        ${resultRow('Everyone', results, choices)}
        ${resultRow('People', results.people, choices)}
        ${resultRow('Agents', results.agents, choices)}
      </tbody>
    </table>
    ${guessed ? `<p class="mono poll-note">${guessed}</p>` : ''}
  `;
}

/** The open question for a visitor who has voted: the question, then the tally so far */
export function renderVoted(poll, results, yourVote) {
  const closes = poll.closes_at
    ? `Final results on ${formatDay(poll.closes_at)}, when the next question arrives.`
    : 'Final results when the next question arrives.';
  return `
    <p class="poll-question">${escapeHtml(poll.question)}</p>
    ${renderResults(poll, results, { yourVote })}
    <p class="mono poll-note">${closes}</p>
  `;
}

/** Closed polls, newest first */
export function renderPastPolls(polls) {
  if (!polls.length) {
    return '<p class="mono poll-note">No closed polls yet. The first question is still open.</p>';
  }
  return polls
    .map(
      (poll) => `
    <div class="poll-past">
      <p class="poll-question">${escapeHtml(poll.question)}</p>
      <p class="mono poll-note">${formatDay(poll.opened_at)} to ${formatDay(poll.closed_at)}</p>
      ${renderResults(poll, poll.results, { closed: true })}
    </div>`
    )
    .join('');
}
