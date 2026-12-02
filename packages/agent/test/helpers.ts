import { AdjustableClock, type JtiStore } from "@no-identity/protocol";

export class MemoryJtis implements JtiStore {
  private readonly keys = new Map<string, number>();
  seen(key: string): boolean {
    return this.keys.has(key);
  }
  record(key: string, exp: number): void {
    this.keys.set(key, exp);
  }
}

export const clock = () => new AdjustableClock();
