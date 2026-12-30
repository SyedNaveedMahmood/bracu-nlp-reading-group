/**
 * Backend for the BRACU NLP Reading Group website.
 * The Google Sheet this script is attached to is the database.
 * Setup steps: see SETUP.md.
 */

const VOTES_EACH = 3;
const MAX_OPEN_SUGGESTIONS = 5; // per member
const CODE_MINUTES = 10;
const TOKEN_DAYS = 120;
const TIME_ZONE = 'Asia/Dhaka';

const TABS = {
  Sessions: ['date', 'time', 'place', 'title', 'paper_url', 'presenter', 'slides_url', 'note'],
  Papers: ['id', 'title', 'url', 'suggested_by', 'added_at', 'status'],
  Votes: ['email', 'paper_id', 'votes', 'updated_at'],
  Members: ['email', 'name', 'wants_to_present', 'registered_at'],
  Settings: ['setting', 'value'],
};

/** Run once from the Apps Script editor. Safe to run again: it never clears data. */
function setup() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();
  props.setProperty('SHEET_ID', book.getId());
  if (!props.getProperty('SECRET')) {
    props.setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());
  }
  Object.keys(TABS).forEach((name) => {
    const heads = TABS[name];
    const tab = book.getSheetByName(name) || book.insertSheet(name);
    if (tab.getLastRow() > 0) return;
    // Plain text, so Sheets does not turn dates and times into something else.
    tab.getRange(1, 1, tab.getMaxRows(), heads.length).setNumberFormat('@');
    tab.getRange(1, 1, 1, heads.length).setValues([heads]).setFontWeight('bold');
    tab.setFrozenRows(1);
    if (name === 'Sessions') {
      tab.appendRow(['2027-01-03', '', '',
        'From Word to World: Can Large Language Models be Implicit Text-based World Models?',
        'https://aclanthology.org/2026.acl-long.366.pdf', 'Nafisa', '',
        'Read the paper, and a bit on world models in general.']);
    }
    if (name === 'Settings') tab.appendRow(['voting_open', 'yes']);
  });
}

function doGet() {
  return reply_(() => publicState_());
}

function doPost(e) {
  return reply_(() => {
    const body = JSON.parse(e.postData.contents);
    const actions = {
      requestCode: requestCode_, verify: verify_, me: me_, vote: vote_, suggest: suggest_,
    };
    if (!Object.prototype.hasOwnProperty.call(actions, body.action)) fail_('Unknown request.');
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(15000)) fail_('The site is busy. Try again in a moment.');
    try {
      const result = actions[body.action](body);
      SpreadsheetApp.flush();
      return result;
    } finally {
      lock.releaseLock();
    }
  });
}

// ---------- actions ----------

function publicState_() {
  const papers = openPapers_();
  const totals = {};
  rows_('Votes').forEach((v) => {
    totals[v.paper_id] = (totals[v.paper_id] || 0) + (Number(v.votes) || 0);
  });
  return {
    votingOpen: votingOpen_(),
    votesEach: VOTES_EACH,
    sessions: rows_('Sessions').filter((s) => s.date && s.title).map((s) => ({
      date: s.date, time: s.time, place: s.place, title: s.title,
      paperUrl: s.paper_url, presenter: s.presenter, slidesUrl: s.slides_url, note: s.note,
    })),
    papers: papers.map((p) => ({ id: p.id, title: p.title, url: p.url, votes: totals[p.id] || 0 })),
  };
}

function requestCode_(body) {
  const email = email_(body.email);
  const name = text_(body.name, 80);
  if (!name) fail_('Add your name.');
  const cache = CacheService.getScriptCache();
  if (cache.get('wait:' + email)) fail_('A code was just sent. Wait a minute before asking for another.');
  const sent = Number(cache.get('sent:' + email) || 0);
  if (sent >= 5) fail_('Too many codes requested for this email. Try again in an hour.');
  if (MailApp.getRemainingDailyQuota() < 1) fail_('No more codes can be emailed today. Please try again tomorrow.');

  const code = code_();
  const pending = { code: code, name: name, present: body.present === true, tries: 0, until: Date.now() + CODE_MINUTES * 60000 };
  MailApp.sendEmail({
    to: email,
    subject: code + ' is your BRACU NLP Reading Group code',
    body: 'Your code is ' + code + '. It works for ' + CODE_MINUTES + ' minutes.\n\n' +
      'If you did not try to register on the reading group website, ignore this email.',
    name: 'BRACU NLP Reading Group',
  });
  cache.put('code:' + email, JSON.stringify(pending), CODE_MINUTES * 60);
  cache.put('wait:' + email, '1', 60);
  cache.put('sent:' + email, String(sent + 1), 3600);
  return {};
}

function verify_(body) {
  const email = email_(body.email);
  const cache = CacheService.getScriptCache();
  const pending = JSON.parse(cache.get('code:' + email) || 'null');
  if (!pending || pending.until < Date.now()) fail_('That code has expired. Ask for a new one.');
  if (String(body.code || '').trim() !== pending.code) {
    pending.tries += 1;
    if (pending.tries >= 5) {
      cache.remove('code:' + email);
      fail_('Too many wrong codes. Ask for a new one.');
    }
    cache.put('code:' + email, JSON.stringify(pending), CODE_MINUTES * 60);
    fail_('That code is not right. Check the email and try again.');
  }
  cache.remove('code:' + email);

  const members = rows_('Members');
  const known = members.find((m) => m.email === email);
  if (known) {
    known.name = pending.name;
    if (pending.present) known.wants_to_present = 'yes';
    writeRows_('Members', members);
  } else {
    append_('Members', { email: email, name: pending.name, wants_to_present: pending.present ? 'yes' : 'no', registered_at: now_() });
  }
  return Object.assign({ token: makeToken_(email) }, memberState_(email));
}

function me_(body) {
  return memberState_(signedIn_(body.token));
}

/** Saves a member's whole ballot at once: { paperId: numberOfVotes }. */
function vote_(body) {
  const email = signedIn_(body.token);
  if (!votingOpen_()) fail_('Voting is closed right now.');
  const open = openPapers_().map((p) => p.id);
  const wanted = body.votes && typeof body.votes === 'object' ? body.votes : {};
  const mine = [];
  let used = 0;
  Object.keys(wanted).forEach((id) => {
    const n = wanted[id];
    if (!Number.isInteger(n) || n < 0 || n > VOTES_EACH) fail_('That is not a valid vote.');
    if (n === 0 || open.indexOf(id) < 0) return;
    used += n;
    mine.push({ email: email, paper_id: id, votes: n, updated_at: now_() });
  });
  if (used > VOTES_EACH) fail_('You have ' + VOTES_EACH + ' votes in total.');
  // Votes on papers that have left the ballot stay in the sheet as a record.
  const others = rows_('Votes').filter((v) => v.email !== email || open.indexOf(v.paper_id) < 0);
  writeRows_('Votes', others.concat(mine));
  SpreadsheetApp.flush();
  return memberState_(email);
}

function suggest_(body) {
  const email = signedIn_(body.token);
  const title = text_(body.title, 250);
  const url = String(body.url || '').trim();
  if (!title) fail_('Add the paper title.');
  if (url.length > 500 || !/^https:\/\/[^\s"'<>]+\.[^\s"'<>]+$/i.test(url)) fail_('Add a link that starts with https://');
  const open = openPapers_();
  const key = (u) => u.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
  if (open.some((p) => key(p.url) === key(url) || p.title.toLowerCase() === title.toLowerCase())) {
    fail_('That paper is already on the ballot.');
  }
  if (open.filter((p) => p.suggested_by === email).length >= MAX_OPEN_SUGGESTIONS) {
    fail_('You already have ' + MAX_OPEN_SUGGESTIONS + ' papers on the ballot.');
  }
  append_('Papers', { id: 'p' + Utilities.getUuid().slice(0, 8), title: title, url: url, suggested_by: email, added_at: now_(), status: 'open' });
  SpreadsheetApp.flush();
  return memberState_(email);
}

// ---------- helpers ----------

/** The public state plus this member's own name and votes. */
function memberState_(email) {
  const member = rows_('Members').find((m) => m.email === email);
  const state = publicState_();
  const open = state.papers.map((p) => p.id);
  const votes = {};
  rows_('Votes').forEach((v) => {
    if (v.email === email && open.indexOf(v.paper_id) >= 0) votes[v.paper_id] = Number(v.votes) || 0;
  });
  return { state: state, me: { name: member.name, votes: votes } };
}

function openPapers_() {
  return rows_('Papers').filter((p) => p.id && p.title && p.status.toLowerCase() === 'open');
}

function votingOpen_() {
  const row = rows_('Settings').find((s) => s.setting === 'voting_open');
  return !row || !/^(no|false|closed)$/i.test(row.value);
}

function email_(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 200 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(email)) fail_('Check the email address.');
  return email;
}

function text_(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function code_() {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid());
  const n = bytes.slice(0, 4).reduce((sum, b) => sum * 256 + (b & 255), 0);
  return String(n % 1000000).padStart(6, '0');
}

function sign_(text) {
  const secret = PropertiesService.getScriptProperties().getProperty('SECRET');
  if (!secret) fail_('The site is not set up yet: run setup() first.');
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(text, secret));
}

function makeToken_(email) {
  const body = Utilities.base64EncodeWebSafe(JSON.stringify({ email: email, until: Date.now() + TOKEN_DAYS * 86400000 }), Utilities.Charset.UTF_8);
  return body + '.' + sign_(body);
}

function signedIn_(token) {
  const parts = String(token || '').split('.');
  if (parts.length === 2 && sign_(parts[0]) === parts[1]) {
    const data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8'));
    if (data.until > Date.now() && rows_('Members').some((m) => m.email === data.email)) return data.email;
  }
  fail_('Please register or sign in again.', 'signed_out');
}

function now_() {
  return Utilities.formatDate(new Date(), TIME_ZONE, 'yyyy-MM-dd HH:mm');
}

function tab_(name) {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) fail_('The site is not set up yet: run setup() first.');
  return SpreadsheetApp.openById(id).getSheetByName(name);
}

/** Rows as objects keyed by the header row, every value as text. Blank rows are skipped. */
function rows_(name) {
  const all = tab_(name).getDataRange().getValues();
  const heads = all[0].map(String);
  return all.slice(1).filter((r) => r.some((c) => c !== '')).map((r) => {
    const row = {};
    heads.forEach((h, i) => {
      row[h] = r[i] instanceof Date
        ? Utilities.formatDate(r[i], TIME_ZONE, h === 'time' ? 'h:mm a' : 'yyyy-MM-dd')
        : String(r[i]).trim().replace(/^'(?=[=+\-@'])/, ''); // undo cell_()
    });
    return row;
  });
}

/** Text a visitor typed must never run as a formula in the sheet. */
function cell_(value) {
  return typeof value === 'string' && /^[=+\-@']/.test(value) ? "'" + value : value;
}

function append_(name, row) {
  const tab = tab_(name);
  const heads = tab.getRange(1, 1, 1, tab.getLastColumn()).getValues()[0];
  tab.appendRow(heads.map((h) => cell_(row[h] === undefined ? '' : row[h])));
}

function writeRows_(name, rows) {
  const tab = tab_(name);
  const heads = tab.getRange(1, 1, 1, tab.getLastColumn()).getValues()[0];
  const before = tab.getLastRow() - 1;
  if (rows.length) {
    tab.getRange(2, 1, rows.length, heads.length)
      .setValues(rows.map((r) => heads.map((h) => cell_(r[h] === undefined ? '' : r[h]))));
  }
  if (before > rows.length) tab.getRange(2 + rows.length, 1, before - rows.length, heads.length).clearContent();
}

function fail_(message, code) {
  const error = new Error(message);
  error.forVisitor = true;
  error.code = code || '';
  throw error;
}

function reply_(work) {
  let out;
  try {
    out = Object.assign({ ok: true }, work());
  } catch (error) {
    if (!error.forVisitor) console.error(error);
    out = { ok: false, code: error.code || '', error: error.forVisitor ? error.message : 'Something went wrong. Please try again.' };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}
