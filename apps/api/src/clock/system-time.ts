/** The wall clock. The only place in the api that reads real time; the clock module builds on it. */
export function systemNow(): Date {
  return new Date();
}
