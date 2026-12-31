// One community's ledger, replayed act by act. The state is plain JSON, so a witness can keep it and
// go on from there. applyEntry either applies the whole act or throws an ActError and changes nothing.
import { isDidKey } from "@fascia/passport-core";
import { refuse } from "./errors.js";
import { DAY, NOTICE_SECONDS, RULES, checkPublication, policyHash } from "./policy.js";
import { amountForTerms, levyOn, splitRelease, timeAmount } from "./amounts.js";
import { UUID_RE, actHash, checkEntry, checkOpenedCover, checkOpenedLedger, checkShape, hashOf, newSalt } from "./act.js";

export const RESTORE_WAIT_SECONDS = 7 * DAY;
export const COVER_WINDOW_SECONDS = 90 * DAY;
export const SHARED_LIMIT_PER_ACCOUNT = 120;
export const MIN_STEWARDS = 2;
export const EMPTY_LOG = hashOf({ v: `${RULES}/log` });

// communityKey: the did:key the register shows for the community when its ledger begins. Everything
// else is checked from there.
export function createLedger({ communityId, communityKey }) {
  if (!UUID_RE.test(communityId) || !isDidKey(communityKey)) throw new TypeError("a ledger needs a community id and its key");
  return { v: RULES, community_id: communityId, community_key: communityKey, policies: [], accounts: {}, keys: {}, shared: null, stewards: [], holds: {}, engagements: {}, allowances: {}, log: EMPTY_LOG, entries: 0, latest_at: 0 };
}

export function policyAt(state, at) {
  let inForce = null; // published in the order they take effect
  for (const p of state.policies) if (p.document.effective_from <= at) inForce = p;
  return inForce;
}

function account(state, id) {
  return Object.hasOwn(state.accounts, id) ? state.accounts[id] : null;
}
const holdOf = (state, h) => (Object.hasOwn(state.holds, h) ? state.holds[h] : null);
const isOpenMember = (a) => a?.role === "member" && !a.closed;

export function limitOf(state, id, at) {
  const a = account(state, id);
  const p = policyAt(state, at).document;
  if (a.role === "shared") return p.shared.limit;
  return a.raised && at < a.raised.until ? Math.max(a.raised.limit, p.member_limit) : p.member_limit;
}

// An unclaimed hold ends when its date passes, by the clock of whoever acts on it.
const lapsed = (hold, at) => hold.state === "open" && hold.expires_at <= at;
const active = (hold, at) => hold.state === "claimed" || (hold.state === "open" && !lapsed(hold, at));

// The hashes an account has to receive before it can sign anything else.
export function waitingFor(state, id, at) {
  const a = account(state, id);
  if (!a) return [];
  const out = Object.keys(a.waiting);
  for (const h of a.holding) if (lapsed(state.holds[h], at)) out.push(h);
  if (a.role === "shared") for (const [h, al] of Object.entries(state.allowances)) if (!al.ended && al.expires_at <= at) out.push(h);
  return out;
}

export function coveredSince(state, id, since) {
  return account(state, id).covers.reduce((n, c) => (c.at > since ? n + c.amount : n), 0);
}

// ---- the parts of an act's effect on other accounts, run only once every check has passed

function wait(state, id, hash, b, h) {
  if (b === 0 && h === 0) return;
  const w = state.accounts[id].waiting;
  const had = w[hash] ?? { b: 0, h: 0 };
  w[hash] = { b: had.b + b, h: had.h + h };
}

function endHold(state, holdHash, hold, outcome, by, used = 0, sharedGain = 0) {
  hold.state = outcome;
  for (const [id, field] of [[hold.from, "holding"], [hold.to, "giving"]]) state.accounts[id][field] = state.accounts[id][field].filter((x) => x !== holdHash);
  if (outcome !== "paid" && state.engagements[hold.engagement_id] === holdHash) delete state.engagements[hold.engagement_id];
  let heldChange = -used;
  if (hold.cover > 0) {
    const al = state.allowances[hold.allowance];
    const unused = hold.cover - used;
    if (al.ended) heldChange -= unused;
    else al.left += unused;
    const payer = state.accounts[hold.from];
    payer.covers = payer.covers.map((c) => (c.hold === holdHash ? { ...c, amount: used } : c)).filter((c) => c.amount > 0);
  }
  if (state.shared) wait(state, state.shared, by, sharedGain - used, heldChange);
}

// ---- what each kind of act does. Each returns its own account's change and a commit for the rest.

const HANDLERS = {
  open(state, act) {
    if (act.role === "shared") {
      if (state.shared) refuse("account_exists", "the community has its shared account");
      if (act.card !== undefined) refuse("act_malformed", "a shared account names no card");
    } else if (!state.shared) refuse("shared_missing", "the shared account comes first");
    else if (act.card === undefined) refuse("act_malformed", "a member's account names the card it was opened with");
    return { b: 0, h: 0 };
  },

  rekey(state, act, { a }) {
    return { b: 0, h: 0, commit: (entry) => {
      const restored = act.restored_by !== undefined;
      const objection = !restored && entry.key === a.previous_key;
      if (restored) {
        a.previous_key = a.waiting_until ? a.previous_key : a.key;
        a.waiting_until = act.at + RESTORE_WAIT_SECONDS;
      } else if (objection) {
        a.previous_key = null;
        a.waiting_until = null;
      }
      a.key = act.new_key;
      state.keys[act.new_key] = act.account;
    } };
  },

  hold(state, act, { a, policy, opened, at }) {
    if (state.stewards.length < MIN_STEWARDS) refuse("stewards_missing", "a community needs two appointed stewards first");
    if (act.to === act.account) refuse("own_payment", "nobody pays themselves");
    const to = account(state, act.to);
    if (!to || to.closed) refuse("account_unknown", "the giver has no open account here");
    if (Object.hasOwn(state.engagements, act.engagement_id)) {
      const other = state.holds[state.engagements[act.engagement_id]];
      if (other.state === "paid" || active(other, at) || other.from !== act.account) refuse("hold_exists", "this engagement has its hold");
    }
    const amount = amountForTerms(act.terms, policy);
    if (act.max !== amount + levyOn(amount, policy.levy_bp)) refuse("amount_wrong", "max must be the amount and the levy on it");
    if (act.expires_at <= at) refuse("act_malformed", "a hold must end after it begins");
    const { amount: cover, allowance } = opened.cover;
    const shortfall = shortOf(state, act.account, act.max, at);
    if (cover !== 0 && cover !== shortfall) refuse("cover_wrong", "the shared account covers what is short, and no more");
    if (cover === 0 && allowance !== null) refuse("cover_wrong", "nothing is covered, so no allowance is named");
    if (cover === 0 && shortfall > 0) refuse("over_limit", "this would go past the limit");
    if (cover > 0) {
      const al = Object.hasOwn(state.allowances, allowance) ? state.allowances[allowance] : null;
      if (!al || al.ended || al.expires_at <= at || al.left < cover) refuse("cover_unavailable", "no allowance has that much left");
      if (coveredSince(state, act.account, at - COVER_WINDOW_SECONDS) + cover > policy.shared.cover_per_quarter) refuse("cover_unavailable", "this member has been covered for as much as a quarter allows");
    }
    return { b: 0, h: act.max - cover, commit: (_entry, hash) => {
      state.holds[hash] = { from: act.account, to: act.to, engagement_id: act.engagement_id, terms: act.terms, amount, max: act.max, levy_bp: policy.levy_bp, cover, allowance, expires_at: act.expires_at, state: "open", claim: null, claimed: 0 };
      state.engagements[act.engagement_id] = hash;
      a.holding.push(hash);
      to.giving.push(hash);
      if (cover > 0) {
        state.allowances[allowance].left -= cover;
        a.covers = a.covers.filter((c) => c.at > at - COVER_WINDOW_SECONDS);
        a.covers.push({ at, amount: cover, hold: hash });
      }
    } };
  },

  cancel(state, act, { at }) {
    const hold = holdOf(state, act.hold);
    if (!hold) refuse("hold_unknown", "no such hold");
    const holder = hold.from === act.account;
    if (!holder && hold.to !== act.account) refuse("not_yours", "only the two people in it can cancel a hold");
    if (!active(hold, at)) refuse("hold_ended", "the hold has ended");
    if (holder && hold.state === "claimed") refuse("hold_claimed", "a claimed hold is released, or settled by a steward");
    const own = hold.max - hold.cover;
    return { b: 0, h: holder ? -own : 0, commit: (_entry, hash) => {
      endHold(state, act.hold, hold, "cancelled", hash);
      if (!holder) wait(state, hold.from, hash, 0, -own);
    } };
  },

  claim(state, act, { at }) {
    const hold = holdOf(state, act.hold);
    if (!hold || hold.to !== act.account) refuse("hold_unknown", "no hold for this account to claim");
    if (hold.state !== "open" || lapsed(hold, at)) refuse("hold_ended", "the hold is claimed or has ended");
    if (act.by === hold.from) refuse("own_payment", "a steward does not sign in an engagement of their own");
    if (hold.terms.type === "time") {
      if (act.minutes === undefined || act.minutes > hold.terms.minutes || act.amount !== timeAmount(act.minutes, hold.terms.rate)) refuse("amount_wrong", "a claim is the minutes given, at the hold's rate, and never above the hold");
    } else if (act.minutes !== undefined || act.amount > hold.amount) refuse("amount_wrong", "a claim is never above its hold");
    return { b: 0, h: 0, commit: (_entry, hash) => {
      hold.state = "claimed";
      hold.claim = hash;
      hold.claimed = act.amount;
    } };
  },

  release(state, act) {
    const hold = holdOf(state, act.hold);
    if (!hold) refuse("hold_unknown", "no such hold");
    const holder = hold.from === act.account;
    if (hold.to === act.account) refuse("own_payment", "nobody releases ACT to themselves");
    if (!holder && !state.stewards.includes(act.account)) refuse("not_steward", "only the receiver or an appointed steward can release");
    if (hold.state !== "claimed" || hold.claim !== act.claim) refuse("not_claimed", "a release names the claim it answers");
    if (act.amount > hold.claimed) refuse("amount_wrong", "a release is never above its claim");
    if (holder && act.amount === 0) refuse("amount_wrong", "only a steward can settle a claim at nothing");
    const s = splitRelease({ amount: act.amount, levyBp: hold.levy_bp, max: hold.max, cover: hold.cover });
    return { b: holder ? -s.own : 0, h: holder ? -s.ownHeld : 0, commit: (_entry, hash) => {
      endHold(state, act.hold, hold, "paid", hash, s.covered, s.levy);
      wait(state, hold.to, hash, act.amount, 0);
      if (!holder) wait(state, hold.from, hash, -s.own, -s.ownHeld);
    } };
  },

  receipt(state, act, { a, at }) {
    const due = new Set(waitingFor(state, act.account, at));
    let b = 0;
    let h = 0;
    const lapsedHolds = [];
    const endedAllowances = [];
    for (const name of act.names) {
      if (!due.has(name)) refuse("receipt_wrong", "this is not waiting for the account");
      if (Object.hasOwn(a.waiting, name)) {
        b += a.waiting[name].b;
        h += a.waiting[name].h;
      } else if (holdOf(state, name)) {
        h -= state.holds[name].max - state.holds[name].cover;
        lapsedHolds.push(name);
      } else {
        h -= state.allowances[name].left;
        endedAllowances.push(name);
      }
    }
    return { b, h, commit: (_entry, hash) => {
      for (const name of act.names) delete a.waiting[name];
      for (const name of endedAllowances) Object.assign(state.allowances[name], { ended: true, left: 0 });
      for (const name of lapsedHolds) endHold(state, name, state.holds[name], "expired", hash);
    } };
  },

  allowance(state, act, { a, policy, at }) {
    if (a.role !== "shared") refuse("not_shared", "only the shared account sets an allowance aside");
    if (act.expires_at <= at) refuse("act_malformed", "an allowance must end after it begins");
    const members = Object.values(state.accounts).filter(isOpenMember).length;
    const limit = Math.min(policy.shared.limit, members * SHARED_LIMIT_PER_ACCOUNT);
    if (a.balance - a.held - act.amount < -limit) refuse("shared_over_limit", "the shared account cannot go that far");
    return { b: 0, h: act.amount, commit: (_entry, hash) => {
      state.allowances[hash] = { amount: act.amount, left: act.amount, expires_at: act.expires_at, ended: false };
    } };
  },

  gift(state, act, { a }) {
    if (a.role === "shared") refuse("own_payment", "the shared account cannot give to itself");
    if (a.balance - a.held < act.amount) refuse("gift_too_large", "a gift comes from what a member has, not from their limit");
    return { b: -act.amount, h: 0, commit: (_entry, hash) => wait(state, state.shared, hash, act.amount, 0) };
  },

  appoint(state, act, { a }) {
    if (a.role !== "shared") refuse("not_shared", "stewards are appointed on the shared account");
    if (!act.stewards.every((id) => isOpenMember(account(state, id)))) refuse("account_unknown", "a steward needs an open account here");
    return { b: 0, h: 0, commit: () => { state.stewards = [...act.stewards]; } };
  },

  limit(state, act, { policy, at }) {
    if (!state.stewards.includes(act.account)) refuse("not_steward", "only an appointed steward can raise a limit");
    if (act.target === act.account) refuse("own_payment", "a steward cannot raise their own limit");
    const target = account(state, act.target);
    if (!isOpenMember(target)) refuse("account_unknown", "no open member's account there");
    if (act.limit < policy.member_limit || act.limit > policy.raised_limit_max) refuse("limit_wrong", "the limit is outside what the policy allows");
    if (act.until <= at) refuse("act_malformed", "a higher limit must end after it begins");
    return { b: 0, h: 0, commit: () => { target.raised = { limit: act.limit, until: act.until }; } };
  },

  close(state, act, { a, at }) {
    const byCommunity = a.role === "shared";
    if (byCommunity !== (act.target !== undefined)) refuse("act_malformed", "the community names the account it closes; a member closes their own");
    const id = byCommunity ? act.target : act.account;
    const t = account(state, id);
    if (!isOpenMember(t)) refuse("account_unknown", "no open member's account there");
    if ([...t.holding, ...t.giving].some((h) => active(state.holds[h], at))) refuse("holds_open", "finish or cancel what is in progress first");
    if (!byCommunity && t.balance < 0) refuse("owes", "an account below zero is closed by the community");
    const end = () => {
      state.stewards = state.stewards.filter((x) => x !== id);
      Object.assign(t, { closed: true, balance: 0, held: 0, waiting: {} });
    };
    const had = t.balance;
    if (!byCommunity) return { b: -had, h: 0, commit: (_entry, hash) => {
      wait(state, state.shared, hash, had, 0);
      end();
    } };
    const left = t.balance + Object.values(t.waiting).reduce((n, w) => n + w.b, 0);
    return { b: left, h: 0, commit: (_entry, hash) => {
      for (const h of [...t.holding]) endHold(state, h, state.holds[h], "expired", hash);
      end();
    } };
  },
};

// How much of `max` this member has no room for.
export function shortOf(state, id, max, at) {
  const a = account(state, id);
  const room = Math.max(0, a.balance - a.held + limitOf(state, id, at));
  return Math.max(0, max - room);
}

const WHILE_RESTORING = ["rekey", "receipt", "claim", "cancel"];
const NEEDS_ACTIVE = ["hold", "allowance"];
const COMMUNITY_KINDS = ["open", "appoint", "rekey", "close"];
const STEWARD_KINDS = ["allowance", "claim", "cancel"];

// Everything but the signatures and the stated ledger. Changes nothing.
function plan(state, act, opened) {
  if (act.community_id !== state.community_id) refuse("wrong_community", "this act belongs to another community");
  const at = act.at;
  const inForce = policyAt(state, at);
  if (!inForce) refuse("act_off", "no policy is in force");
  if (act.policy !== inForce.hash) refuse("policy_wrong", "the act names a policy that is not in force", { policy: inForce.hash });
  const policy = inForce.document;
  let a = account(state, act.account);
  if (act.kind === "open") {
    if (a) refuse("account_exists", "this account is open");
    if (act.seq !== 1 || act.prev !== null) refuse("chain_behind", "an account begins at 1", { seq: 0, head: null });
    if (act.role === "member" && !policy.active) refuse("act_off", "ACT is switched off here");
    a = { role: act.role, key: null, previous_key: null, waiting_until: null, seq: 0, head: null, at: 0, balance: 0, held: 0, raised: null, closed: false, waiting: {}, holding: [], giving: [], covers: [], seen: [] };
  } else {
    if (!a) refuse("account_unknown", "no such account");
    if (a.closed) refuse("account_closed", "the account is closed");
    if (act.seq !== a.seq + 1 || act.prev !== a.head) refuse("chain_behind", "sign again on the account's latest act", { seq: a.seq, head: a.head });
  }
  if (at < a.at) refuse("time_wrong", "an act cannot be earlier than the one before it");
  if (NEEDS_ACTIVE.includes(act.kind) && !policy.active) refuse("act_off", "ACT is switched off here");
  if (a.waiting_until && at < a.waiting_until && !WHILE_RESTORING.includes(act.kind)) refuse("account_waiting", "a restored account can earn at once and pay after seven days", { until: a.waiting_until });
  if (act.kind !== "receipt" && act.kind !== "rekey" && act.kind !== "open") {
    const due = waitingFor(state, act.account, at);
    if (due.length) refuse("receipt_first", "receive what is waiting first", { names: due });
  }
  const effect = HANDLERS[act.kind](state, act, { a, policy, at, opened });
  const limit = act.kind === "open" ? (act.role === "shared" ? policy.shared.limit : policy.member_limit) : limitOf(state, act.account, at);
  return { a, effect, after: { balance: a.balance + effect.b, held: a.held + effect.h, limit } };
}

// Who may sign this act. a: the account as it stands, or the new one for `open`.
function checkSigner(state, entry, a) {
  const { act, key } = entry;
  const wrong = (m) => refuse("key_wrong", m);
  if (act.kind === "open") {
    if (act.role === "shared" ? key !== state.community_key : Object.hasOwn(state.keys, key) || key === state.community_key) wrong(act.role === "shared" ? "the community's own key opens its shared account" : "every account has a key of its own");
    return;
  }
  if (act.kind === "rekey") {
    const owner = Object.hasOwn(state.keys, act.new_key) ? state.keys[act.new_key] : null;
    if (owner !== null && owner !== act.account) wrong("that key belongs to another account");
    if (act.restored_by !== undefined) {
      const s = account(state, act.restored_by);
      if (a.role === "shared" || act.restored_by === act.account || !state.stewards.includes(act.restored_by)) refuse("not_steward", "another appointed steward restores an account");
      if (s.waiting_until && act.at < s.waiting_until) refuse("account_waiting", "the steward's own account is being restored");
      if (key !== act.new_key || owner !== null || entry.cosign.key !== s.key) wrong("a restore is signed by the new key and the steward");
      return;
    }
    const objecting = a.waiting_until && act.at < a.waiting_until && key === a.previous_key;
    if ((key !== a.key && !objecting) || entry.cosign.key !== act.new_key) wrong("a move is signed by the old key and the new one");
    if (act.new_key === a.key) wrong("that is the key already");
    return;
  }
  if (a.role === "shared") {
    const byCommunity = COMMUNITY_KINDS.includes(act.kind) || (act.kind === "receipt" && act.by === undefined);
    if (byCommunity) {
      if (key !== a.key) wrong("the community's own key signs this");
      return;
    }
    if (act.kind === "hold") refuse("shared_cannot_pay", "crediting people from the shared account waits for counsel (decision 82, A10)");
    if (!STEWARD_KINDS.includes(act.kind) && act.kind !== "receipt") refuse("act_malformed", `the shared account does not sign a ${act.kind}`);
    if (act.by === undefined || !state.stewards.includes(act.by)) refuse("not_steward", "an appointed steward signs for the shared account");
    const s = account(state, act.by);
    if (s.waiting_until && act.at < s.waiting_until) refuse("account_waiting", "the steward's own account is being restored");
    if (key !== s.key) wrong("not the steward's current key");
    return;
  }
  if (act.by !== undefined) refuse("act_malformed", "only the shared account is signed for by someone else");
  if (key !== a.key) wrong("not the account's current key");
}

function applyPolicy(state, entry) {
  const key = state.shared ? state.accounts[state.shared].key : state.community_key;
  const document = checkPublication(state.community_id, key, entry);
  const hash = policyHash(document);
  const last = state.policies.at(-1);
  if (last) {
    if (document.effective_from < entry.at + NOTICE_SECONDS) refuse("policy_invalid", "a change needs 14 days' notice");
    if (document.effective_from <= last.document.effective_from) refuse("policy_invalid", "a change takes effect after the one before it");
    if (entry.at < last.at) refuse("policy_invalid", "published before the one before it");
  }
  state.policies.push({ hash, at: entry.at, document });
  return hashOf({ policy: hash, at: entry.at });
}

// entry: { act, key, sig, opened, cosign? } or a published policy, { policy, at, sig }.
// Returns { state, hash, account }. The state is changed in place.
// Options: now, to refuse an act dated more than `skew` seconds away from it. A replay leaves it out.
export function applyEntry(state, entry, { now, skew = 600 } = {}) {
  if (now !== undefined && Math.abs((entry?.act ?? entry)?.at - now) > skew) refuse("time_wrong", "the act is not dated now");
  let logged;
  if (entry?.policy !== undefined && entry.act === undefined) logged = applyPolicy(state, entry);
  else {
    checkEntry(entry);
    const { act } = entry;
    const hash = actHash(act);
    const known = act.community_id === state.community_id ? account(state, act.account) : null;
    if (known && act.seq <= known.seq) {
      const [seenHash, seenKey] = known.seen[act.seq - 1];
      if (seenHash === hash) refuse("repeat", "this act is in the ledger");
      if (seenKey === entry.key && !act.replaces?.includes(seenHash)) refuse("two_histories", "two different acts signed for one place in the account", { seq: act.seq, other: seenHash });
    }
    const opened = { ledger: checkOpenedLedger(entry) };
    if (act.kind === "hold") opened.cover = checkOpenedCover(entry);
    if (known && !known.closed) checkSigner(state, entry, known);
    const { a, effect, after } = plan(state, act, opened);
    if (!known) checkSigner(state, entry, a);
    for (const k of ["balance", "held", "limit"]) if (opened.ledger[k] !== after[k]) refuse("ledger_wrong", `the act states the wrong ${k}`, { after });
    // Nothing below here can refuse.
    if (act.kind === "open") {
      a.key = entry.key;
      state.accounts[act.account] = a;
      state.keys[entry.key] = act.account;
      if (act.role === "shared") state.shared = act.account;
    }
    Object.assign(a, { balance: after.balance, held: after.held, seq: act.seq, head: hash, at: act.at });
    a.seen.push([hash, entry.key]);
    effect.commit?.(entry, hash);
    logged = hash;
  }
  state.log = hashOf({ prev: state.log, entry: logged });
  state.entries += 1;
  state.latest_at = Math.max(state.latest_at, entry.act?.at ?? entry.at);
  return { state, hash: logged, account: entry.act?.account ?? null };
}

export function replay({ communityId, communityKey, entries }, state = createLedger({ communityId, communityKey })) {
  entries.forEach((entry, i) => {
    try {
      applyEntry(state, entry);
    } catch (e) {
      e.index = i;
      throw e;
    }
  });
  return state;
}

// Every account with what is still arriving. Always zero.
export function sumOf(state) {
  let sum = 0;
  for (const a of Object.values(state.accounts)) sum += a.balance + Object.values(a.waiting).reduce((n, w) => n + w.b, 0);
  return sum;
}

// Drafts the next act for an account: works out what its ledger will be and salts it. The result goes to
// signAct. For a hold, `cover: true` asks the shared account for what is short.
export function prepareAct(state, { account: id, kind, at, cover = false, replaces, salts = [newSalt(), newSalt()], ...fields }) {
  const inForce = policyAt(state, at) ?? refuse("act_off", "no policy is in force");
  const a = account(state, id);
  const act = { v: RULES, community_id: state.community_id, account: id, kind, seq: (a?.seq ?? 0) + 1, prev: a?.head ?? null, policy: inForce.hash, at, ...fields };
  if (replaces) act.replaces = replaces;
  const opened = {};
  if (kind === "hold") {
    const amount = amountForTerms(act.terms, inForce.document);
    act.max ??= amount + levyOn(amount, inForce.document.levy_bp);
    const short = cover && a ? shortOf(state, id, act.max, at) : 0;
    const allowance = short ? Object.keys(state.allowances).find((h) => !state.allowances[h].ended && state.allowances[h].expires_at > at && state.allowances[h].left >= short) ?? refuse("cover_unavailable", "no allowance has that much left") : null;
    opened.cover = { salt: salts[1], amount: short, allowance };
    act.cover = hashOf(opened.cover);
  }
  act.ledger = hashOf({}); // a placeholder of the right shape, for the check that follows
  checkShape(act);
  opened.ledger = { salt: salts[0], ...plan(state, act, opened).after };
  act.ledger = hashOf(opened.ledger);
  return { act, opened };
}
