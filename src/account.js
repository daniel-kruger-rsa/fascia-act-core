// A member's own copy: checks one account from its own acts and the acts they name, and no other
// account's ledger. It says what the balance is. It cannot say whether the other person's key was
// current or a steward was appointed; the full replay and the witnesses do that.
import { refuse } from "./errors.js";
import { levyOn, splitRelease, timeAmount } from "./amounts.js";
import { actHash, checkEntry, checkOpenedCover, checkOpenedLedger } from "./act.js";
import { policyHash } from "./policy.js";

// entries: the account's own, in order, with what they opened. named: the acts they refer to, in the
// public form. policies: the documents they name.
export function replayAccount({ entries, named = [], policies }) {
  const byHash = new Map();
  for (const e of named) byHash.set(actHash(checkEntry(e).act), e.act);
  const policyOf = new Map(policies.map((p) => [policyHash(p), p]));
  const levyBp = (hold) => (policyOf.get(hold.policy) ?? refuse("policy_wrong", "a policy is missing")).levy_bp;
  const need = (h) => byHash.get(h) ?? refuse("act_missing", "an act this account names was not given", { hash: h });
  const mine = new Map();
  const received = new Set();
  const view = { account: null, key: null, seq: 0, head: null, balance: 0, held: 0, limit: 0 };

  const ownHeld = (h) => {
    const hold = need(h);
    return hold.max - (mine.get(h) ?? refuse("hold_unknown", "not this account's hold")).cover;
  };
  const released = (r) => {
    const hold = need(r.hold);
    return splitRelease({ amount: r.amount, levyBp: levyBp(hold), max: hold.max, cover: mine.get(r.hold).cover });
  };

  for (const entry of entries) {
    const { act } = checkEntry(entry);
    const hash = actHash(act);
    if (view.account && act.account !== view.account) refuse("not_yours", "an act of another account");
    if (act.seq !== view.seq + 1 || act.prev !== view.head) refuse("chain_behind", "an act is missing or out of order");
    if (act.role === "shared") refuse("not_yours", "a shared account needs the full replay");
    if (act.seq === 1 ? act.kind !== "open" : act.kind === "open") refuse("act_malformed", "an account begins with open, once");
    if (act.kind !== "open" && act.kind !== "rekey" && entry.key !== view.key) refuse("key_wrong", "not the account's current key");
    if (act.kind === "rekey" && act.restored_by === undefined && entry.key !== view.key && entry.key !== view.previous) refuse("key_wrong", "not the account's key");
    const ledger = checkOpenedLedger(entry);
    byHash.set(hash, act);
    let b = 0;
    let h = 0;
    if (act.kind === "hold") {
      const cover = checkOpenedCover(entry).amount;
      mine.set(hash, { cover });
      h = act.max - cover;
    } else if (act.kind === "cancel" && mine.has(act.hold)) h = -ownHeld(act.hold);
    else if (act.kind === "release" && mine.has(act.hold)) {
      const s = released(act);
      b = -s.own;
      h = -s.ownHeld;
    } else if (act.kind === "gift") b = -act.amount;
    else if (act.kind === "close") b = -view.balance;
    else if (act.kind === "receipt") {
      for (const name of act.names) {
        if (received.has(name)) refuse("receipt_wrong", "received twice");
        received.add(name);
        const n = need(name);
        if (n.kind === "hold" || (n.kind === "cancel" && mine.has(n.hold))) h -= ownHeld(n.kind === "hold" ? name : n.hold);
        else if (n.kind === "release" && mine.has(n.hold)) {
          const s = released(n);
          b -= s.own;
          h -= s.ownHeld;
        } else if (n.kind === "release" && need(n.hold).to === act.account) b += n.amount;
        else refuse("receipt_wrong", "nothing in that act is for this account");
      }
    }
    if (ledger.balance !== view.balance + b || ledger.held !== view.held + h) refuse("ledger_wrong", "the ledger stated does not follow from the acts", { seq: act.seq });
    if (act.kind === "open") view.key = entry.key;
    if (act.kind === "rekey") {
      view.previous = view.key;
      view.key = act.new_key;
    }
    Object.assign(view, { account: act.account, seq: act.seq, head: hash, balance: ledger.balance, held: ledger.held, limit: ledger.limit });
  }
  const { previous, ...out } = view;
  return out;
}

// What a giver can check before setting out: this much is set aside for them, for this engagement.
export function checkHoldFor({ entry, account, engagementId, policy }) {
  const { act } = checkEntry(entry);
  if (act.kind !== "hold" || act.to !== account || act.engagement_id !== engagementId) refuse("hold_unknown", "not a hold for this account and engagement");
  if (act.policy !== policyHash(policy)) refuse("policy_wrong", "the hold names another policy");
  const t = act.terms;
  const amount = t.type === "time" ? timeAmount(t.minutes, t.rate) : t.type === "job" ? t.amount : t.price;
  if (act.max !== amount + levyOn(amount, policy.levy_bp)) refuse("amount_wrong", "max is not the amount and its levy");
  return { amount, expires_at: act.expires_at };
}
