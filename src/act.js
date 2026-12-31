// One signed act: its shape, its hash, its signature and the parts hidden behind a salted hash.
import { b64url, canonicalBytes, isDidKey, randomBytes, sha256, verifySignature } from "@fascia/passport-core";
import { RULES } from "./policy.js";
import { refuse } from "./errors.js";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const HASH_RE = /^sha256-[A-Za-z0-9_-]{43}$/;
export const MAX_NAMED = 200;

const uuid = (x) => typeof x === "string" && UUID_RE.test(x);
const hash = (x) => typeof x === "string" && HASH_RE.test(x);
const whole = (x) => Number.isSafeInteger(x) && x >= 0;
const positive = (x) => Number.isSafeInteger(x) && x > 0;
const list = (check, min, max) => (x) => Array.isArray(x) && x.length >= min && x.length <= max && x.every(check) && new Set(x).size === x.length;

const COMMON = { v: (x) => x === RULES, community_id: uuid, account: uuid, kind: (x) => typeof x === "string", seq: positive, prev: (x) => x === null || hash(x), policy: hash, at: whole, ledger: hash };
// `replaces`: acts this phone signed for the same place in the chain, which the service refused.
const OPTIONAL = { replaces: list(hash, 1, 20) };
// `by`: the appointed steward who signs for the shared account.
const KINDS = {
  open: { role: (x) => x === "member" || x === "shared", "card?": hash },
  rekey: { new_key: isDidKey, "restored_by?": uuid },
  hold: { to: uuid, engagement_id: uuid, terms: (x) => x && typeof x === "object", max: positive, cover: hash, expires_at: whole },
  cancel: { hold: hash, "by?": uuid },
  claim: { hold: hash, amount: positive, "minutes?": positive, "by?": uuid },
  release: { hold: hash, claim: hash, amount: whole },
  receipt: { names: list(hash, 1, MAX_NAMED), "by?": uuid },
  allowance: { amount: positive, expires_at: whole, by: uuid },
  gift: { amount: positive },
  appoint: { stewards: list(uuid, 0, 50) },
  limit: { target: uuid, limit: whole, until: whole },
  close: { "target?": uuid },
};
export const ACT_KINDS = Object.freeze(Object.keys(KINDS));

export function checkShape(act) {
  if (!act || typeof act !== "object" || Array.isArray(act)) refuse("act_malformed", "no act");
  const own = Object.hasOwn(KINDS, act.kind) ? KINDS[act.kind] : refuse("kind_unknown", `no act of kind ${act.kind} in ${RULES}`);
  const known = new Set();
  const field = (name, check, optional) => {
    known.add(name);
    if (act[name] === undefined ? !optional : !check(act[name])) refuse("act_malformed", `${act.kind}: ${name} is missing or wrong`);
  };
  for (const [name, check] of Object.entries(COMMON)) field(name, check, false);
  for (const [name, check] of Object.entries(OPTIONAL)) field(name, check, true);
  for (const [name, check] of Object.entries(own)) field(name.replace("?", ""), check, name.endsWith("?"));
  for (const name of Object.keys(act)) if (!known.has(name)) refuse("act_malformed", `${act.kind}: unknown field ${name}`);
  return act;
}

export const hashOf = (value) => `sha256-${b64url.encode(sha256(canonicalBytes(value)))}`;
export const actHash = hashOf;
export const newSalt = () => b64url.encode(randomBytes(16));

function checkSalted(value, keys, stated, what) {
  const ok = value && typeof value === "object" && Object.keys(value).length === keys.length + 1 && typeof value.salt === "string" && /^[A-Za-z0-9_-]{22}$/.test(value.salt) && keys.every((k) => value[k] !== undefined);
  let same = false;
  try {
    same = ok && hashOf(value) === stated;
  } catch {
    same = false;
  }
  if (!same) refuse("opened_wrong", `the ${what} shown is not the one that was signed`);
  return value;
}
// What only the service and the witnesses are shown.
export const checkOpenedLedger = (entry) => checkSalted(entry.opened?.ledger, ["balance", "held", "limit"], entry.act.ledger, "ledger");
export const checkOpenedCover = (entry) => checkSalted(entry.opened?.cover, ["amount", "allowance"], entry.act.cover, "cover");

function signedBy(key, act, sig) {
  try {
    return verifySignature(key, canonicalBytes(act), b64url.decode(sig));
  } catch {
    return false;
  }
}

// The shape and the signatures, which is all that the other person in an engagement can check.
export function checkEntry(entry) {
  checkShape(entry?.act);
  if (!signedBy(entry.key, entry.act, entry.sig)) refuse("signature_wrong", "the signature is not over this act");
  if (entry.act.kind === "rekey" && !signedBy(entry.cosign?.key, entry.act, entry.cosign?.sig)) refuse("signature_wrong", "a rekey needs its second signature");
  return entry;
}

export async function signAct(signer, { act, opened }, cosigner = undefined) {
  checkShape(act);
  const bytes = canonicalBytes(act);
  const entry = { act, key: signer.did, sig: b64url.encode(await signer.sign(bytes)), opened };
  if (cosigner) entry.cosign = { key: cosigner.did, sig: b64url.encode(await cosigner.sign(bytes)) };
  return entry;
}

// The form the other person may see: no balance, no limit, and nothing that tells a covered hold apart.
export function publicEntry({ opened, ...rest }) {
  return rest;
}

// Two histories: the same key signed two different acts for the same place in one account, and neither
// says it replaces the other. Needs no ledger, so anyone who holds the pair can check it.
export function isTwoHistories(a, b) {
  try {
    checkEntry(a);
    checkEntry(b);
  } catch {
    return false;
  }
  const [x, y] = [a.act, b.act];
  if (a.key !== b.key || x.community_id !== y.community_id || x.account !== y.account || x.seq !== y.seq) return false;
  const [hx, hy] = [actHash(x), actHash(y)];
  return hx !== hy && !x.replaces?.includes(hy) && !y.replaces?.includes(hx);
}
