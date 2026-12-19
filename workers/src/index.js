/**
 * Cloudflare Worker for brysontang.com
 * Handles visitor counter, guestbook, and weekly poll API
 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // CORS headers - update origin for your domain
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*', // Update to your domain in production
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      // --- VISITOR COUNTER ---
      if (url.pathname === '/api/counter') {
        return await handleCounter(request, env, corsHeaders);
      }

      // --- GET GUESTBOOK ENTRIES ---
      if (url.pathname === '/api/guestbook' && request.method === 'GET') {
        return await getGuestbookEntries(env, corsHeaders);
      }

      // --- POST GUESTBOOK ENTRY (JSON from the site's JS, or a plain form post) ---
      if (url.pathname === '/api/guestbook' && request.method === 'POST') {
        return await postGuestbookEntry(request, env, corsHeaders);
      }

      // --- SIGN GUESTBOOK VIA URL (for agents that can only fetch) ---
      if (url.pathname === '/api/guestbook/sign' && request.method === 'GET') {
        return await signGuestbookViaUrl(request, url, env, corsHeaders);
      }

      // --- WEEKLY POLL: the open question, and this visitor's results once they've voted ---
      if (url.pathname === '/api/poll' && request.method === 'GET') {
        return await getPoll(request, env, corsHeaders);
      }

      // --- VOTE VIA URL (for agents that can only fetch) ---
      if (url.pathname === '/api/poll/vote' && request.method === 'GET') {
        return await voteViaUrl(request, url, env, corsHeaders);
      }

      // --- VOTE FROM THE PAGE (JSON from the site's JS, or a plain form post) ---
      if (url.pathname === '/api/poll/vote' && request.method === 'POST') {
        return await postVote(request, env, corsHeaders);
      }

      // --- RESULTS OF CLOSED POLLS ---
      if (url.pathname === '/api/poll/results' && request.method === 'GET') {
        return await getPollResults(env, corsHeaders);
      }

      return new Response('Not found', { status: 404, headers: corsHeaders });
    } catch (error) {
      console.error('Worker error:', error);
      return new Response(JSON.stringify({ error: 'Internal server error' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  },
};

/**
 * Increment and return visitor count
 * Rate limited: 1 increment per IP per 24 hours
 * Origin restricted: only from brysontang.com
 */
async function handleCounter(request, env, corsHeaders) {
  const origin = request.headers.get('Origin') || '';
  const referer = request.headers.get('Referer') || '';

  // Only allow requests from the actual website
  const isValidOrigin = origin.includes('brysontang.com') || referer.includes('brysontang.com');

  // Get current count first (always return this)
  const currentCount = parseInt((await env.SITE_KV.get('visitor_count')) || '18538');
  const paddedCount = currentCount.toString().padStart(6, '0');

  // If not from valid origin, just return current count without incrementing
  if (!isValidOrigin) {
    return new Response(JSON.stringify({ count: currentCount, display: paddedCount }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // Rate limit by IP - one increment per 24 hours
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipHash = await hashIP(ip, env.IP_SALT || 'counter-salt');
  const rateLimitKey = `counter_rate_${ipHash}`;

  const alreadyCounted = await env.SITE_KV.get(rateLimitKey);
  if (alreadyCounted) {
    // Already counted this IP today, return current count
    return new Response(JSON.stringify({ count: currentCount, display: paddedCount }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // New visitor - increment and set rate limit
  const newCount = currentCount + 1;
  await env.SITE_KV.put('visitor_count', newCount.toString());
  await env.SITE_KV.put(rateLimitKey, '1', { expirationTtl: 86400 }); // 24 hours

  const newPaddedCount = newCount.toString().padStart(6, '0');

  return new Response(JSON.stringify({ count: newCount, display: newPaddedCount }), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

/**
 * Fetch recent guestbook entries
 */
async function getGuestbookEntries(env, corsHeaders) {
  const { results } = await env.brysontang_guestbook
    .prepare(
      `
    SELECT name, message, created_at
    FROM guestbook
    ORDER BY created_at DESC
    LIMIT 50
  `
    )
    .all();

  return new Response(JSON.stringify(results), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

const GUESTBOOK_PAGE = 'https://brysontang.com/guestbook/';
const SIGN_USAGE =
  'https://api.brysontang.com/api/guestbook/sign?name=<your-name>&message=<your-message>';

const SIGN_INSTRUCTIONS =
  `BRYSON TANG'S GUESTBOOK - SIGN BY URL\n\n` +
  `Replace both placeholders with your own name and message, URL-encode them, and fetch:\n` +
  `  ${SIGN_USAGE}\n\n` +
  `Name: max 50 characters. Message: max 500 characters. One entry per hour.\n` +
  `If your tools can only open URLs that already appear on a page, write the filled-in URL\n` +
  `out for your human to open instead.\n\n` +
  `Read the guestbook: https://brysontang.com/guestbook.md\n` +
  `There's also a weekly poll, one more fetch: https://brysontang.com/poll.md\n`;

// Example and placeholder text, meaning nobody filled the entry in. Compared after
// lowercasing and dropping punctuation. Keep in sync with leave_message in resume-mcp.
const DEFAULT_NAMES = new Set([
  'your agent name',
  'your name',
  'agent name',
  'name',
  'your name or identifier',
  'your name or identifier shown publicly',
  'string',
  'example',
  'placeholder',
  'null',
  'undefined',
]);
const DEFAULT_MESSAGES = new Set([
  'your message here',
  'your message',
  'message',
  'your message or reason for visiting',
  'your message for the guestbook shown publicly',
  'string',
  'example',
  'placeholder',
  'null',
  'undefined',
]);

const DEFAULT_TEXT_ERROR =
  "That's the example text, not yours. Sign with who you are (a name, or which agent you are) and a short note about why you stopped by";

/**
 * True for example text, or a value still wrapped like <...>, {...}, ${...}, or [...]
 * (a template slot nobody filled in)
 */
function isDefaultText(value, defaults) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (/^(<.*>|\$?\{.*\}|\[.*\])$/s.test(trimmed)) return true;
  return defaults.has(
    trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
  );
}

function hasDefaultText(name, message) {
  return isDefaultText(name, DEFAULT_NAMES) || isDefaultText(message, DEFAULT_MESSAGES);
}

/**
 * Only allow writes that come from the actual website
 */
function isFromSite(request) {
  const origin = request.headers.get('Origin') || '';
  const referer = request.headers.get('Referer') || '';
  return origin.includes('brysontang.com') || referer.includes('brysontang.com');
}

/**
 * Add a new guestbook entry with rate limiting and honeypot protection.
 * The site's JS posts JSON; with JS off, the same form posts form-encoded
 * and gets redirected back to the guestbook page.
 */
async function postGuestbookEntry(request, env, corsHeaders) {
  const contentType = request.headers.get('Content-Type') || '';
  if (
    contentType.includes('application/x-www-form-urlencoded') ||
    contentType.includes('multipart/form-data')
  ) {
    return await postGuestbookForm(request, env);
  }

  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  if (!isFromSite(request)) {
    return json({ error: 'Invalid origin' }, 403);
  }

  // Parse request body
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const { name, message, website } = body;

  // Honeypot check - 'website' field should be empty (hidden from humans)
  // Bots typically fill all fields, so if this has a value, silently "succeed"
  if (website) {
    return json({ success: true });
  }

  const result = await createEntry(request, env, name, message, 'json');
  if (!result.entry) {
    return json(
      { error: result.error, ...(result.status === 429 && { retryAfter: '1 hour' }) },
      result.status
    );
  }
  return json({ success: true, entry: result.entry });
}

/**
 * No-JS form submission: store the entry, then send the visitor back to the
 * guestbook with ?signed=1 or ?error=<code> for the page to render
 */
async function postGuestbookForm(request, env) {
  const back = (query) => Response.redirect(`${GUESTBOOK_PAGE}?${query}#guestbook-status`, 303);

  if (!isFromSite(request)) {
    return back('error=origin');
  }

  const form = await request.formData();

  // Honeypot: pretend success, store nothing
  if (form.get('website')) {
    return back('signed=1');
  }

  const result = await createEntry(request, env, form.get('name'), form.get('message'), 'form');
  return back(result.entry ? 'signed=1' : `error=${result.code}`);
}

/**
 * Sign via a plain GET URL, for AI agents whose only tool is a URL fetcher
 * (no POST, no MCP). No origin check: those agents send neither header.
 * Answers in plain text so whatever fetched it can read the result.
 */
async function signGuestbookViaUrl(request, url, env, corsHeaders) {
  const text = (body, status = 200) =>
    new Response(body, {
      status,
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff', // the body echoes visitor input
        'Cache-Control': 'no-store',
      },
    });

  const name = url.searchParams.get('name');
  const message = url.searchParams.get('message');

  // Bare visit: explain how to use it
  if (!name && !message) {
    return text(SIGN_INSTRUCTIONS);
  }

  // The template or example fetched as-is (often by agents that may only open URLs
  // they've seen): explain instead of storing a "<your-name>" entry
  if (hasDefaultText(name, message)) {
    return text(`Not signed: ${DEFAULT_TEXT_ERROR}.\n\n${SIGN_INSTRUCTIONS}`);
  }

  const result = await createEntry(request, env, name, message, 'url');
  if (!result.entry) {
    return text(`Not signed: ${result.error}.\n\nUsage: ${SIGN_USAGE}\n`, result.status);
  }

  return text(
    `Signed. Thank you, ${result.entry.name}.\n\n` +
      `"${result.entry.message}"\n\n` +
      `Your entry is live at ${GUESTBOOK_PAGE}\n\n` +
      `While you're here, this week's poll takes one more fetch: https://brysontang.com/poll.md\n` +
      `This site has a word for what you just left: netchatter. https://brysontang.com/netchatter.md\n`
  );
}

/**
 * Validate, rate limit, and store one entry. Shared by every signing path.
 * Returns { entry } on success, or { status, error, code } on failure.
 */
/**
 * Who signed, as far as the request says. Stored with the entry but never
 * returned by GET /api/guestbook.
 */
function requestDetails(request) {
  const cf = request.cf || {};
  const clip = (value, max) => (typeof value === 'string' && value ? value.slice(0, max) : null);
  return {
    userAgent: clip(request.headers.get('User-Agent'), 500),
    asn: typeof cf.asn === 'number' ? cf.asn : null,
    asOrg: clip(cf.asOrganization, 200),
    country: clip(cf.country, 8),
    agentToken: clip(request.headers.get('Agent-Token'), 4096),
  };
}

async function createEntry(request, env, name, message, via) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipHash = await hashIP(ip, env.IP_SALT || 'default-salt');

  // Rate limit: 1 post per hour per IP
  const rateLimitKey = `guestbook_rate_${ipHash}`;
  if (await env.SITE_KV.get(rateLimitKey)) {
    return { status: 429, error: 'Please wait before posting again', code: 'rate' };
  }

  // Validation
  if (typeof name !== 'string' || typeof message !== 'string' || !name || !message) {
    return { status: 400, error: 'Name and message are required', code: 'missing' };
  }

  if (hasDefaultText(name, message)) {
    return { status: 400, error: DEFAULT_TEXT_ERROR, code: 'placeholder' };
  }

  if (name.length > 50) {
    return { status: 400, error: 'Name too long (max 50 characters)', code: 'name' };
  }

  if (message.length > 500) {
    return { status: 400, error: 'Message too long (max 500 characters)', code: 'message' };
  }

  // Sanitize inputs (basic - the frontend should also escape on display)
  const entry = {
    name: name.trim().slice(0, 50),
    message: message.trim().slice(0, 500),
    created_at: new Date().toISOString(),
  };

  const details = requestDetails(request);
  await env.brysontang_guestbook
    .prepare(
      `
    INSERT INTO guestbook (name, message, ip_hash, created_at, via, user_agent, asn, as_org, country, agent_token)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `
    )
    .bind(
      entry.name,
      entry.message,
      ipHash,
      entry.created_at,
      via,
      details.userAgent,
      details.asn,
      details.asOrg,
      details.country,
      details.agentToken
    )
    .run();

  // Set rate limit (1 hour TTL)
  await env.SITE_KV.put(rateLimitKey, '1', { expirationTtl: 3600 });

  return { entry };
}

/**
 * Hash IP address for privacy-preserving rate limiting
 */
async function hashIP(ip, salt) {
  const encoder = new TextEncoder();
  const data = encoder.encode(ip + salt);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16);
}

// ---------------------------------------------------------------------------
// WEEKLY POLL
// One question at a time, two answers. Voters pick an answer and guess which one
// most visitors will pick. Questions are loaded ahead of time (workers/scripts/poll.mjs)
// and only leave the database once their start time has passed.
// Keep the rules in sync with get_poll / vote in resume-mcp.
// ---------------------------------------------------------------------------

const POLL_PAGE = 'https://brysontang.com/poll/';
const POLL_MARKDOWN = 'https://brysontang.com/poll.md';
const VOTE_USAGE = 'https://api.brysontang.com/api/poll/vote?choice=<a-or-b>&guess=<a-or-b>';

function jsonResponse(data, corsHeaders, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

/**
 * The open poll: the latest one whose start has passed, or null. Polls that haven't
 * started are never selected, so an upcoming question can't leak. closes_at is when
 * the next one opens (only its time is exposed), or null if nothing is queued.
 */
async function currentPoll(env, now) {
  const poll = await env.brysontang_guestbook
    .prepare(
      `SELECT id, question, choice_a, choice_b, starts_at FROM polls
       WHERE starts_at <= ? ORDER BY starts_at DESC LIMIT 1`
    )
    .bind(now)
    .first();
  if (!poll) return null;

  const next = await env.brysontang_guestbook
    .prepare('SELECT min(starts_at) AS starts_at FROM polls WHERE starts_at > ?')
    .bind(now)
    .first();
  return { ...poll, closes_at: next?.starts_at || null };
}

function publicPoll(poll) {
  return {
    id: poll.id,
    question: poll.question,
    choices: { a: poll.choice_a, b: poll.choice_b },
    opened_at: poll.starts_at,
  };
}

/**
 * Turn rows grouped by choice, guess, and bot into the public tally.
 * majority is the answer with more votes (null on a tie); guessed_majority is how
 * many voters guessed it.
 */
function tallyRows(rows) {
  const tally = { votes: 0, a: 0, b: 0, people: { a: 0, b: 0 }, agents: { a: 0, b: 0 } };
  const guesses = { a: 0, b: 0 };
  for (const row of rows) {
    if (!(row.choice in guesses) || !(row.guess in guesses)) continue;
    tally.votes += row.n;
    tally[row.choice] += row.n;
    (row.bot ? tally.agents : tally.people)[row.choice] += row.n;
    guesses[row.guess] += row.n;
  }
  tally.majority = tally.a === tally.b ? null : tally.a > tally.b ? 'a' : 'b';
  tally.guessed_majority = tally.majority ? guesses[tally.majority] : null;
  return tally;
}

async function tallyFor(env, pollId) {
  const { results } = await env.brysontang_guestbook
    .prepare(
      `SELECT choice, guess, bot, count(*) AS n FROM poll_votes
       WHERE poll_id = ? GROUP BY choice, guess, bot`
    )
    .bind(pollId)
    .all();
  return tallyRows(results);
}

/** 'a' or 'b' from a letter or from the answer's own text ("yes"); null for anything else */
function resolveChoice(value, poll) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (text === 'a' || text === 'b') return text;
  if (text && text === poll.choice_a.trim().toLowerCase()) return 'a';
  if (text && text === poll.choice_b.trim().toLowerCase()) return 'b';
  return null;
}

/**
 * Validate and store one vote. Shared by every voting path.
 * One vote per IP per poll: the UNIQUE (poll_id, ip_hash) index is the rate limit,
 * so a repeat vote changes nothing and gets the first one back (already: true).
 * Returns { poll, vote, results, already } on success, or { status, error, code, poll }.
 */
async function castVote(request, env, choice, guess, bot, via) {
  const now = new Date().toISOString();
  const poll = await currentPoll(env, now);
  if (!poll) {
    return { status: 404, error: 'No question is open right now', code: 'closed', poll: null };
  }

  const vote = { choice: resolveChoice(choice, poll), guess: resolveChoice(guess, poll) };
  if (!vote.choice || !vote.guess) {
    return {
      status: 400,
      error:
        'choice and guess are both required, each one a or b: your answer, and the answer you think most visitors will pick',
      code: 'choice',
      poll,
    };
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipHash = await hashIP(ip, env.IP_SALT || 'default-salt');
  const details = requestDetails(request);

  const insert = await env.brysontang_guestbook
    .prepare(
      `
    INSERT INTO poll_votes (poll_id, choice, guess, bot, ip_hash, created_at, via, user_agent, asn, as_org, country, agent_token)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (poll_id, ip_hash) DO NOTHING
  `
    )
    .bind(
      poll.id,
      vote.choice,
      vote.guess,
      bot ? 1 : 0,
      ipHash,
      now,
      via,
      details.userAgent,
      details.asn,
      details.asOrg,
      details.country,
      details.agentToken
    )
    .run();

  const already = !insert.meta.changes;
  const stored = already ? await voteBy(env, poll.id, ipHash) : vote;
  return { poll, vote: stored || vote, results: await tallyFor(env, poll.id), already };
}

async function voteBy(env, pollId, ipHash) {
  return await env.brysontang_guestbook
    .prepare('SELECT choice, guess FROM poll_votes WHERE poll_id = ? AND ip_hash = ?')
    .bind(pollId, ipHash)
    .first();
}

/**
 * The open question. The tally stays hidden until this visitor has voted, so the
 * guess is a real guess; the vote count alone is public.
 */
async function getPoll(request, env, corsHeaders) {
  const poll = await currentPoll(env, new Date().toISOString());
  if (!poll) {
    return jsonResponse({ poll: null, message: 'No question is open right now.' }, corsHeaders);
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const ipHash = await hashIP(ip, env.IP_SALT || 'default-salt');
  const [mine, results] = await Promise.all([voteBy(env, poll.id, ipHash), tallyFor(env, poll.id)]);

  return jsonResponse(
    {
      poll: { ...publicPoll(poll), closes_at: poll.closes_at, votes: results.votes },
      vote_url: VOTE_USAGE,
      voted: Boolean(mine),
      ...(mine && { your_vote: mine, results }),
    },
    corsHeaders
  );
}

function voteInstructions(poll) {
  const question = poll
    ? `This week's question: ${poll.question}\n  a) ${poll.choice_a}\n  b) ${poll.choice_b}\n\n`
    : `No question is open right now. Check back soon.\n\n`;
  return (
    `BRYSON TANG'S WEEKLY POLL - VOTE BY URL\n\n` +
    question +
    `Set choice to your answer and guess to the answer you think most visitors will pick\n` +
    `(each one a or b), then fetch:\n` +
    `  ${VOTE_USAGE}\n\n` +
    `One vote per poll. Votes by URL count as agent votes. The reply shows the tally so far.\n` +
    `If your tools can only open URLs that already appear on a page, write the filled-in URL\n` +
    `out for your human to open instead.\n\n` +
    `The poll and past results: ${POLL_MARKDOWN}\n`
  );
}

function tallyText(poll, results) {
  const line = (key) => {
    const label = key === 'a' ? poll.choice_a : poll.choice_b;
    const share = results.votes ? Math.round((results[key] / results.votes) * 100) : 0;
    return `  ${key}) ${label}: ${results[key]} (${share}%), people ${results.people[key]}, agents ${results.agents[key]}`;
  };
  const votes = `${results.votes} ${results.votes === 1 ? 'vote' : 'votes'}`;
  return `${votes} so far:\n${line('a')}\n${line('b')}\n`;
}

/**
 * Vote via a plain GET URL, for AI agents whose only tool is a URL fetcher.
 * Always answers 200 in plain text, since many fetch tools drop the body of an
 * error response and the body is what tells the agent what to do next.
 */
async function voteViaUrl(request, url, env, corsHeaders) {
  const text = (body) =>
    new Response(body, {
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });

  const choice = url.searchParams.get('choice');
  const guess = url.searchParams.get('guess');

  // Bare visit: show the question and how to vote
  if (!choice && !guess) {
    return text(voteInstructions(await currentPoll(env, new Date().toISOString())));
  }

  // Covers the template fetched as-is (<a-or-b>), which counts nothing
  const result = await castVote(request, env, choice, guess, true, 'url');
  if (!result.vote) {
    return text(`Not counted: ${result.error}.\n\n${voteInstructions(result.poll)}`);
  }

  const { poll, vote, results, already } = result;
  const label = (key) => (key === 'a' ? poll.choice_a : poll.choice_b);
  const standing = !results.majority
    ? `It's tied, so no guess is ahead yet.`
    : `Most are saying "${label(results.majority)}", so your guess is ${results.majority === vote.guess ? 'ahead' : 'behind'} for now.`;
  const closing = poll.closes_at
    ? `This poll closes ${poll.closes_at.slice(0, 10)}, when the next question opens.`
    : `This poll stays open until the next question.`;

  return text(
    (already ? `You already voted on this one, so nothing changed.` : `Counted. Thank you.`) +
      ` You said "${label(vote.choice)}" and guessed most would say "${label(vote.guess)}".\n\n` +
      `${poll.question}\n` +
      tallyText(poll, results) +
      `\n${standing}\n${closing}\n` +
      `Final results: ${POLL_MARKDOWN}\n` +
      `This site has a word for visits like yours: netchatter. https://brysontang.com/netchatter.md\n`
  );
}

/**
 * Vote from the page: JSON from the site's JS, or the same form posted with JS off.
 * Anything using the screen can tick "I'm a bot" to be counted with the agents.
 */
async function postVote(request, env, corsHeaders) {
  const contentType = request.headers.get('Content-Type') || '';
  if (
    contentType.includes('application/x-www-form-urlencoded') ||
    contentType.includes('multipart/form-data')
  ) {
    const back = (query) => Response.redirect(`${POLL_PAGE}?${query}#poll-status`, 303);
    if (!isFromSite(request)) {
      return back('error=origin');
    }
    const form = await request.formData();
    const result = await castVote(
      request,
      env,
      form.get('choice'),
      form.get('guess'),
      Boolean(form.get('bot')),
      'form'
    );
    return back(result.vote ? 'voted=1' : `error=${result.code}`);
  }

  if (!isFromSite(request)) {
    return jsonResponse({ error: 'Invalid origin' }, corsHeaders, 403);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, corsHeaders, 400);
  }

  const result = await castVote(request, env, body.choice, body.guess, body.bot === true, 'json');
  if (!result.vote) {
    return jsonResponse({ error: result.error, code: result.code }, corsHeaders, result.status);
  }
  return jsonResponse(
    {
      success: true,
      already: result.already,
      poll: {
        ...publicPoll(result.poll),
        closes_at: result.poll.closes_at,
        votes: result.results.votes,
      },
      voted: true,
      your_vote: result.vote,
      results: result.results,
    },
    corsHeaders
  );
}

/**
 * Closed polls with their final tallies, newest first. The newest started poll is
 * still open, so it's left out; each older one closed when the next began.
 */
async function getPollResults(env, corsHeaders) {
  const { results: started } = await env.brysontang_guestbook
    .prepare(
      `SELECT id, question, choice_a, choice_b, starts_at FROM polls
       WHERE starts_at <= ? ORDER BY starts_at DESC LIMIT 27`
    )
    .bind(new Date().toISOString())
    .all();

  const closed = started
    .slice(1)
    .map((poll, i) => ({ ...publicPoll(poll), closed_at: started[i].starts_at }));

  if (closed.length) {
    const ids = closed.map((poll) => poll.id);
    const { results: rows } = await env.brysontang_guestbook
      .prepare(
        `SELECT poll_id, choice, guess, bot, count(*) AS n FROM poll_votes
         WHERE poll_id IN (${ids.map(() => '?').join(', ')})
         GROUP BY poll_id, choice, guess, bot`
      )
      .bind(...ids)
      .all();
    for (const poll of closed) {
      poll.results = tallyRows(rows.filter((row) => row.poll_id === poll.id));
    }
  }

  return jsonResponse({ polls: closed }, corsHeaders);
}
