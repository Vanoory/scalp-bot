import type { Settings } from "../config.js";

/**
 * Рандомная пауза между сделками. Отсчёт идёт от НАЧАЛА сделки (момента открытия),
 * длительность — случайное число в [cooldownMinSec, cooldownMaxSec].
 */
export class Cooldown {
  private until = 0;

  constructor(private getSettings: () => Settings) {}

  /** Вызывается в момент открытия сделки */
  startFromTradeOpen(): number {
    const s = this.getSettings();
    const min = Math.max(0, s.cooldownMinSec);
    const max = Math.max(min, s.cooldownMaxSec);
    const durationSec = min + Math.random() * (max - min);
    this.until = Date.now() + durationSec * 1000;
    return Math.round(durationSec);
  }

  isActive(): boolean {
    return Date.now() < this.until;
  }

  remainingSec(): number {
    return Math.max(0, Math.ceil((this.until - Date.now()) / 1000));
  }

  reset(): void {
    this.until = 0;
  }
}
