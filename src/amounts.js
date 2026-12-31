// Whole numbers only. One ACT is one minute at the normal rate.
import { NORMAL_RATE } from "./policy.js";
import { refuse } from "./errors.js";

// a * b / c, rounded to the nearest whole number, halves up, without floating point.
function scale(a, b, c) {
  return Number((2n * BigInt(a) * BigInt(b) + BigInt(c)) / (2n * BigInt(c)));
}

export function timeAmount(minutes, rate) {
  return scale(minutes, rate, 60);
}

export function levyOn(amount, levyBp) {
  return scale(amount, levyBp, 10000);
}

const positive = (n) => Number.isSafeInteger(n) && n > 0;
const exact = (o, keys) => o && typeof o === "object" && Object.keys(o).length === keys.length && keys.every((k) => o[k] !== undefined);

// What a hold is for, and the ACT it comes to under this policy. The category is left out on purpose:
// a witness sees that a rate or a job amount is one the policy has, and never what the help was. That
// the category matches is for the service, which reads the engagement.
export function amountForTerms(terms, policy) {
  if (terms?.type === "time" && exact(terms, ["type", "minutes", "rate"])) {
    if (!positive(terms.minutes) || terms.minutes > 100000) refuse("act_malformed", "minutes must be a positive whole number");
    if (terms.rate !== NORMAL_RATE && !Object.values(policy.rates).includes(terms.rate)) refuse("rate_wrong", "the policy has no such rate");
    const amount = timeAmount(terms.minutes, terms.rate);
    if (amount < 1) refuse("act_malformed", "the time comes to nothing");
    return amount;
  }
  if (terms?.type === "job" && exact(terms, ["type", "amount"])) {
    if (!Object.values(policy.jobs).includes(terms.amount)) refuse("rate_wrong", "the policy has no job at that amount");
    return terms.amount;
  }
  if (terms?.type === "goods" && exact(terms, ["type", "price"])) {
    if (!policy.goods.open) refuse("goods_closed", "this community does not sell goods for ACT");
    if (!positive(terms.price)) refuse("act_malformed", "a price must be a positive whole number");
    if (terms.price > policy.goods.max_per_sale) refuse("over_cap", "the price is above the community's cap for one sale");
    return terms.price;
  }
  return refuse("act_malformed", "terms must be time, job or goods");
}

// How a release is paid. The receiver's own part goes first and the covered part last, so the shared
// account pays only what the receiver could not.
export function splitRelease({ amount, levyBp, max, cover }) {
  const levy = levyOn(amount, levyBp);
  const paid = amount + levy;
  const ownHeld = max - cover;
  const own = Math.min(paid, ownHeld);
  return { levy, paid, ownHeld, own, covered: paid - own };
}
