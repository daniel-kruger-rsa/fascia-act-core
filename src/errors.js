// Every refusal has a code, so a service, a phone and a witness say the same thing about the same act.
export class ActError extends Error {
  constructor(code, message, extra = undefined) {
    super(message || code);
    this.name = "ActError";
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}
export function refuse(code, message, extra) {
  throw new ActError(code, message, extra);
}
