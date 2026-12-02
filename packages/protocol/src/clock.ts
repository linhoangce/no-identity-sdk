// Adjustable clock. Production offset is zero; test mode advances it through a
// test-only endpoint so expiry paths run without sleeping.

export interface Clock {
  nowMs(): number;
  nowSeconds(): number;
  now(): Date;
}

export class AdjustableClock implements Clock {
  private offsetMs = 0;
  nowMs(): number {
    return Date.now() + this.offsetMs;
  }
  nowSeconds(): number {
    return Math.floor(this.nowMs() / 1000);
  }
  now(): Date {
    return new Date(this.nowMs());
  }
  advanceSeconds(seconds: number): void {
    this.offsetMs += seconds * 1000;
  }
}
