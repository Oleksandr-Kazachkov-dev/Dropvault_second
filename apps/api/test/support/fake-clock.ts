/** A controllable stand-in for ClockService: time moves only when a test says so. */
export class FakeClock {
  private current: Date;

  constructor(start: Date) {
    this.current = new Date(start);
  }

  now(): Promise<Date> {
    return Promise.resolve(new Date(this.current));
  }

  systemNow(): Date {
    return new Date(this.current);
  }

  set(date: Date): void {
    this.current = new Date(date);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}
