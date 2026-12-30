'use strict';
{
  const SITE = window.SITE;
  const $ = (id) => document.getElementById(id);
  const store = {
    get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
    set(key, value) { try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } },
  };

  let state = null; // public data from the Sheet
  let token = store.get('token');
  let me = null; // { name, votes } as last saved on the server
  let ballot = {}; // my votes as shown, possibly not saved yet
  let pendingEmail = '';

  /** Builds an element. Text always goes in as text, never as HTML. */
  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  function safeUrl(url) {
    try { return new URL(url).protocol === 'https:' ? url : ''; } catch { return ''; }
  }

  function link(text, url) {
    return safeUrl(url) ? el('a', { href: url, target: '_blank', rel: 'noopener' }, text) : text;
  }

  function note(id, text = '', isError = false) {
    $(id).textContent = text;
    $(id).classList.toggle('error', isError);
  }

  // ---------- talking to the Sheet ----------

  async function call(action, data) {
    let result;
    try {
      // A plain-text body avoids a CORS preflight, which Apps Script cannot answer.
      const response = await fetch(SITE.apiUrl, action ? { method: 'POST', body: JSON.stringify({ action, ...data }) } : {});
      result = await response.json();
    } catch {
      throw new Error('Could not reach the reading group sheet. Check your connection and try again.');
    }
    if (!result.ok) {
      if (result.code === 'signed_out') signOut();
      throw new Error(result.error);
    }
    return result;
  }

  function accept(result) {
    state = result.state;
    me = result.me;
    ballot = { ...me.votes };
    render();
  }

  function signOut() {
    token = null;
    me = null;
    ballot = {};
    dirty = false;
    clearTimeout(timer);
    store.set('token', null);
    render();
  }

  // ---------- sessions ----------

  function splitSessions() {
    const sessions = (state ? state.sessions : SITE.sessions).filter((s) => /^\d{4}-\d\d-\d\d$/.test(s.date));
    // Sessions stay "upcoming" until the end of their day in Dhaka.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    sessions.sort((a, b) => a.date.localeCompare(b.date));
    return { next: sessions.find((s) => s.date >= today), past: sessions.filter((s) => s.date < today).reverse() };
  }

  function longDate(date, withYear) {
    const [y, m, d] = date.split('-').map(Number);
    const day = new Date(Date.UTC(y, m - 1, d));
    const part = (options) => day.toLocaleDateString('en-GB', { timeZone: 'UTC', ...options });
    return `${part({ weekday: 'long' })} ${d} ${part({ month: 'long' })}${withYear ? ' ' + y : ''}`;
  }

  let shownTitle = '';
  function renderSession() {
    const { next, past } = splitSessions();
    const title = next ? next.title : 'The next paper is up to you';
    $('when').textContent = next ? longDate(next.date) + (next.presenter ? `, presented by ${next.presenter}` : '') : 'No session scheduled yet';
    // Keep hyphenated words such as "Text-based" on one line.
    $('title').replaceChildren(...title.split(/(\s+)/).map((w) => (/-/.test(w) && w.length < 20 ? el('span', { className: 'nowrap' }, w) : w)));
    let where = 'Vote below for what we should read.';
    if (next) {
      const missing = [!next.time && 'time', !next.place && 'room'].filter(Boolean).join(' and ');
      const known = [next.time, next.place].filter(Boolean).join(', ');
      where = (next.note || 'Read the paper before you come.') + (known ? ` ${known}.` : '') + (missing ? ` ${missing[0].toUpperCase() + missing.slice(1)} to be announced.` : '');
    }
    $('where').textContent = where;
    const paper = next && safeUrl(next.paperUrl);
    $('paper-link').hidden = !paper;
    if (paper) $('paper-link').href = paper;
    if (title !== shownTitle) { shownTitle = title; renderStairs(title); }

    $('past-list').replaceChildren(...(past.length ? past.map((s) => el('div', { className: 'past' },
      el('div', {},
        el('h3', {}, link(s.title, s.paperUrl)),
        el('p', { className: 'source' }, longDate(s.date, true) + (s.presenter ? `, presented by ${s.presenter}` : ''))),
      ...(safeUrl(s.slidesUrl) ? [link('Slides', s.slidesUrl)] : [])))
      : [el('p', {}, 'Nothing here yet. Each paper moves here after its session, with slides when the presenter shares them.')]));
  }

  // The causal mask: row n has n cells, because a language model reading word n sees only words 1 to n.
  function renderStairs(title) {
    const words = title.split(/\s+/).filter(Boolean).slice(0, 20);
    const buttons = words.map((word, i) => el('button', { type: 'button', onclick: () => select(i) },
      ...Array.from({ length: i + 1 }, () => el('i')), el('span', {}, word)));
    function select(at) {
      buttons.forEach((b, i) => { b.classList.toggle('on', i === at); b.setAttribute('aria-pressed', i === at); });
      const word = words[at].replace(/[:?,.!]+$/, '');
      $('sees').textContent = `At “${word}”, a language model sees only ${at ? `the ${at + 1} words so far` : 'the first word'}, never what comes after. Pick another word. (Real models work on tokens, often smaller than words.)`;
    }
    $('stairs').style.setProperty('--n', words.length);
    $('stairs').replaceChildren(...buttons);
    select(Math.floor(words.length / 2));
  }

  // ---------- voting ----------

  const each = () => (state ? state.votesEach : 3);
  const used = () => Object.values(ballot).reduce((a, b) => a + b, 0);

  function renderVote() {
    const papers = state ? state.papers : [];
    const canVote = Boolean(state && state.votingOpen);
    const left = each() - used();
    $('left').textContent = !canVote || !papers.length ? '' : me ? `${left} ${left === 1 ? 'vote' : 'votes'} left` : 'Register to vote';
    for (const input of $('suggest').elements) input.disabled = !state;

    let empty = 'The ballot is empty. Suggest the first paper.';
    if (!SITE.apiUrl) empty = 'Voting opens soon.';
    else if (!state) empty = 'Loading the ballot…';
    if (!papers.length) return $('papers').replaceChildren(el('p', { className: 'empty' }, empty));

    const focused = document.activeElement && document.activeElement.dataset.key;
    $('papers').replaceChildren(...papers.map((p) => {
      const mine = ballot[p.id] || 0;
      const others = p.votes - ((me && me.votes[p.id]) || 0);
      const total = others + mine;
      const step = (by, sign, label, off) => {
        const b = el('button', { type: 'button', disabled: !canVote || off, onclick: () => change(p.id, by) }, sign);
        b.dataset.key = p.id + by;
        b.setAttribute('aria-label', `${label}: ${p.title}`);
        return b;
      };
      const host = safeUrl(p.url) ? new URL(p.url).hostname.replace(/^www\./, '') : '';
      return el('div', { className: 'paper' },
        el('div', {}, el('h3', {}, link(p.title, p.url)), el('p', { className: 'source' }, host)),
        el('div', { className: 'tally' },
          ...Array.from({ length: Math.min(total, 40) }, (_, i) => el('i', { className: i >= Math.min(total, 40) - mine ? 'mine' : '' })),
          el('strong', {}, `${total} ${total === 1 ? 'vote' : 'votes'}`)),
        el('div', { className: 'stepper' },
          step(-1, '−', 'Take a vote back from', mine === 0), el('strong', {}, String(mine)), step(1, '+', 'Vote for', left <= 0)));
    }));
    if (focused) {
      const again = $('papers').querySelector(`[data-key="${CSS.escape(focused)}"]`);
      if (again) again.focus({ preventScroll: true });
    }
  }

  let timer = 0;
  let saving = false;
  let dirty = false; // the ballot on screen is not saved yet
  function change(id, by) {
    if (!me) {
      note('join-note', token ? 'Still signing you in. Try again in a moment.' : 'Register first, then your votes count.');
      $('join').scrollIntoView();
      if (!token) $('r-name').focus({ preventScroll: true });
      return;
    }
    const n = (ballot[id] || 0) + by;
    if (n < 0 || used() + by > each()) return;
    ballot = { ...ballot, [id]: n };
    dirty = true;
    note('vote-note', 'Saving…');
    renderVote();
    clearTimeout(timer);
    timer = setTimeout(save, 700);
  }

  async function save() {
    if (saving) return; // the running save starts another one if the ballot moved on
    saving = true;
    const sent = ballot;
    let retry = false;
    try {
      const result = await call('vote', { token, votes: sent });
      if (!token) { /* signed out while saving */ } else if (ballot === sent) {
        dirty = false;
        accept(result);
        note('vote-note', 'Your votes are saved.');
      } else {
        state = result.state;
        me = result.me;
        retry = true;
      }
    } catch (error) {
      clearTimeout(timer);
      dirty = false;
      ballot = me ? { ...me.votes } : {};
      renderVote();
      note('vote-note', `${error.message} Your last change was not saved.`, true);
    }
    saving = false;
    if (retry) { clearTimeout(timer); save(); }
  }

  // ---------- forms ----------

  function onSubmit(formId, noteId, busyText, work) {
    $(formId).addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = $(formId).querySelector('[type=submit]');
      if (button.disabled) return;
      button.disabled = true;
      note(noteId, busyText);
      try { note(noteId, await work()); } catch (error) { note(noteId, error.message, true); }
      button.disabled = false;
    });
  }

  function showJoin() {
    const waiting = !me && Boolean(pendingEmail);
    $('register').hidden = Boolean(me) || waiting;
    $('confirm').hidden = !waiting;
    $('member').hidden = !me;
    $('hero-join').hidden = Boolean(me);
    if (me) $('hello').textContent = `You're in, ${me.name}.`;
    for (const input of $('register').elements) input.disabled = !SITE.apiUrl;
  }

  onSubmit('register', 'join-note', 'Sending the code…', async () => {
    const name = $('r-name').value.trim();
    const email = $('r-email').value.trim();
    if (!name) throw new Error('Add your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Check the email address.');
    await call('requestCode', { name, email, present: $('r-present').checked });
    pendingEmail = email;
    $('code-label').textContent = `6-digit code sent to ${email}`;
    $('c-code').value = '';
    showJoin();
    $('c-code').focus();
    return 'It can take a minute. Check your spam folder too.';
  });

  onSubmit('confirm', 'join-note', 'Checking…', async () => {
    const code = $('c-code').value.trim();
    if (!/^\d{6}$/.test(code)) throw new Error('Enter the 6-digit code from the email.');
    const result = await call('verify', { email: pendingEmail, code });
    pendingEmail = '';
    token = result.token;
    store.set('token', token);
    accept(result);
    return '';
  });

  onSubmit('suggest', 'suggest-note', 'Adding…', async () => {
    if (!me) throw new Error(token ? 'Still signing you in. Try again in a moment.' : 'Register first, then you can suggest papers.');
    const title = $('s-title').value.trim();
    const url = $('s-url').value.trim();
    if (!title) throw new Error('Add the paper title.');
    if (!safeUrl(url)) throw new Error('Add a link that starts with https://');
    const result = await call('suggest', { token, title, url });
    if (dirty) { state = result.state; me = result.me; render(); } else accept(result);
    $('s-title').value = '';
    $('s-url').value = '';
    return 'Added to the ballot.';
  });

  $('back').addEventListener('click', () => { pendingEmail = ''; note('join-note'); showJoin(); });
  $('sign-out').addEventListener('click', () => { note('join-note'); note('vote-note'); signOut(); });

  // ---------- start ----------

  function render() {
    renderSession();
    renderVote();
    showJoin();
    if (state) {
      store.set('state', state);
      if (!state.votingOpen) note('vote-note', 'Voting is closed right now. You can still suggest papers.');
    }
  }

  async function start() {
    if (!SITE.apiUrl) {
      render();
      note('join-note', 'Registration opens soon.');
      return;
    }
    const cached = store.get('state');
    if (cached) SITE.sessions = cached.sessions; // avoids a flash of old session details
    render();
    try {
      if (token) {
        try { return accept(await call('me', { token })); } catch (error) { if (token) throw error; }
      }
      const { votingOpen, votesEach, sessions, papers } = await call();
      state = { votingOpen, votesEach, sessions, papers };
      render();
    } catch (error) {
      $('papers').replaceChildren(el('p', { className: 'empty' }, 'The ballot could not load.'));
      note('vote-note', error.message, true);
    }
  }
  start();
}
