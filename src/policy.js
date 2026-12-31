// The policy a community publishes to turn ACT on: an Identity `policy-profile` document,
// schema fascia.act/1, signed by its Community Agent over { community_id, kind, hash, at }.
import { b64url, canonicalBytes, documentHash, verifySignature } from "@fascia/passport-core";
import { ActError, refuse } from "./errors.js";

export const RULES = "fascia-act/1";
export const POLICY_SCHEMA = "fascia.act/1";
export const DAY = 86400;
export const NOTICE_SECONDS = 14 * DAY;
export const NORMAL_RATE = 60;
const NAME_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

const FIELDS = ["kind", "schema", "rules", "active", "effective_from", "rate_per_hour", "rates", "jobs", "goods", "member_limit", "raised_limit_max", "shared", "pass_on_from", "levy_bp"];

// Throws policy_invalid. Unknown fields are refused: a mistyped one would otherwise be ignored in silence.
export function checkPolicy(p) {
  const bad = (m) => refuse("policy_invalid", m);
  const obj = (x) => x && typeof x === "object" && !Array.isArray(x);
  const only = (x, names, where) => {
    if (!obj(x)) bad(`${where} must be an object`);
    for (const k of Object.keys(x)) if (!names.includes(k)) bad(`${where}: unknown field ${k}`);
    for (const k of names) if (x[k] === undefined) bad(`${where}: ${k} is missing`);
  };
  const int = (x, lo, hi, where) => {
    if (!Number.isSafeInteger(x) || x < lo || x > hi) bad(`${where} must be a whole number from ${lo} to ${hi}`);
  };
  only(p, FIELDS, "policy");
  if (p.kind !== "policy-profile" || p.schema !== POLICY_SCHEMA || p.rules !== RULES) bad("kind, schema or rules is not this version's");
  if (typeof p.active !== "boolean") bad("active must be true or false");
  int(p.effective_from, 0, Number.MAX_SAFE_INTEGER, "effective_from");
  int(p.rate_per_hour, NORMAL_RATE, NORMAL_RATE, "rate_per_hour");
  for (const [field, lo, hi] of [["rates", 30, 120], ["jobs", 5, 480]]) {
    if (!obj(p[field])) bad(`${field} must be an object`);
    for (const [name, v] of Object.entries(p[field])) {
      if (!NAME_RE.test(name)) bad(`${field}: ${name} is not a category`);
      int(v, lo, hi, `${field}.${name}`);
    }
  }
  only(p.goods, ["open", "max_per_sale", "barred"], "goods");
  if (typeof p.goods.open !== "boolean") bad("goods.open must be true or false");
  int(p.goods.max_per_sale, 0, 1200, "goods.max_per_sale");
  if (!Array.isArray(p.goods.barred) || !p.goods.barred.every((x) => typeof x === "string" && NAME_RE.test(x))) bad("goods.barred must list categories");
  int(p.member_limit, 0, 1200, "member_limit");
  int(p.raised_limit_max, p.member_limit, 2400, "raised_limit_max");
  only(p.shared, ["limit", "cover_per_quarter"], "shared");
  int(p.shared.limit, 0, Number.MAX_SAFE_INTEGER, "shared.limit");
  int(p.shared.cover_per_quarter, 0, Number.MAX_SAFE_INTEGER, "shared.cover_per_quarter");
  int(p.pass_on_from, 0, Number.MAX_SAFE_INTEGER, "pass_on_from");
  int(p.levy_bp, 0, 1000, "levy_bp");
  return p;
}

export function policyHash(document) {
  return documentHash(document);
}

// The bytes Identity has the Community Agent sign when it publishes a document.
export function publicationBytes(communityId, document, at) {
  return canonicalBytes({ community_id: communityId, kind: "policy-profile", hash: documentHash(document), at });
}

export async function publishPolicy(signer, communityId, document, at) {
  checkPolicy(document);
  return { policy: document, at, sig: b64url.encode(await signer.sign(publicationBytes(communityId, document, at))) };
}

export function checkPublication(communityId, key, entry) {
  let ok = false;
  try {
    ok = Number.isSafeInteger(entry.at) && verifySignature(key, publicationBytes(communityId, entry.policy, entry.at), b64url.decode(entry.sig));
  } catch (e) {
    if (e instanceof ActError) throw e;
  }
  if (!ok) refuse("signature_wrong", "the policy is not signed by the community's key");
  return checkPolicy(entry.policy);
}
