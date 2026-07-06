import fs from "node:fs";
import path from "node:path";
import type { Position } from "mexc-futures-sdk";
import type { MexcClient } from "../mexc/client.js";
import { log } from "../utils/logger.js";

export interface DayStats {
  /** Дата в формате YYYY-MM-DD (UTC) */
  date: string;
  /** Equity на начало дня */
  startEquity: number;
  /** Реализованный PnL за день */
  realizedPnl: number;
  trades: number;
  wins: number;
  losses: number;
}

interface StateFile {
  day: DayStats;
}

const STATE_PATH = path.resolve(process.cwd(), "config", "state.json");

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Трекинг открытых позиций (через polling REST) и дневной статистики.
 * Когда отслеживаемая позиция исчезает из открытых — тянем историю позиций,
 * чтобы узнать реализованный PnL, и уведомляем.
 */
export class PositionsTracker {
  private tracked = new Map<number, Position>(); // positionId -> last seen
  private day: DayStats;
  private onClosedCallbacks: Array<(pos: Position, pnl: number) => void> = [];

  constructor(private client: MexcClient) {
    this.day = this.loadDay();
  }

  private loadDay(): DayStats {
    try {
      if (fs.existsSync(STATE_PATH)) {
        const raw = JSON.parse(fs.readFileSync(STATE_PATH, "utf-8")) as StateFile;
        if (raw.day?.date === today()) return raw.day;
      }
    } catch {
      // ignore
    }
    return { date: today(), startEquity: 0, realizedPnl: 0, trades: 0, wins: 0, losses: 0 };
  }

  private saveDay(): void {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    fs.writeFileSync(STATE_PATH, JSON.stringify({ day: this.day } satisfies StateFile, null, 2));
  }

  getDayStats(): DayStats {
    this.rolloverIfNeeded(0);
    return this.day;
  }

  /** Сброс статистики при наступлении нового дня */
  private rolloverIfNeeded(currentEquity: number): void {
    if (this.day.date !== today()) {
      this.day = {
        date: today(),
        startEquity: currentEquity,
        realizedPnl: 0,
        trades: 0,
        wins: 0,
        losses: 0,
      };
      this.saveDay();
    }
  }

  /** Инициализация equity начала дня (при старте бота) */
  async init(): Promise<void> {
    const { equity } = await this.client.getBalance();
    this.rolloverIfNeeded(equity);
    if (this.day.startEquity <= 0) {
      this.day.startEquity = equity;
      this.saveDay();
    }
    // Подхватываем уже открытые позиции
    const open = await this.client.getOpenPositions();
    for (const p of open) this.tracked.set(p.positionId, p);
    if (open.length > 0) {
      log.info(`Подхвачено ${open.length} уже открытых позиций`);
    }
  }

  onClosed(fn: (pos: Position, pnl: number) => void): void {
    this.onClosedCallbacks.push(fn);
  }

  registerOpened(pos: Position): void {
    this.tracked.set(pos.positionId, pos);
    this.day.trades += 1;
    this.saveDay();
  }

  /** Инкремент счётчика сделок (когда позиция открыта ботом, но positionId ещё не известен) */
  noteTradeOpened(): void {
    this.day.trades += 1;
    this.saveDay();
  }

  trackedCount(): number {
    return this.tracked.size;
  }

  hasSymbol(symbol: string): boolean {
    for (const p of this.tracked.values()) {
      if (p.symbol === symbol) return true;
    }
    return false;
  }

  getTracked(): Position[] {
    return [...this.tracked.values()];
  }

  /**
   * Один тик поллинга: сверяем открытые позиции с отслеживаемыми,
   * закрытые — ищем в истории для получения PnL.
   */
  async poll(): Promise<void> {
    const open = await this.client.getOpenPositions();
    const openIds = new Set(open.map((p) => p.positionId));

    // Новые позиции (открытые вручную или ботом до регистрации)
    for (const p of open) {
      if (!this.tracked.has(p.positionId)) {
        this.tracked.set(p.positionId, p);
      } else {
        this.tracked.set(p.positionId, p); // обновляем данные
      }
    }

    // Исчезнувшие -> закрыты
    const closedIds: number[] = [];
    for (const id of this.tracked.keys()) {
      if (!openIds.has(id)) closedIds.push(id);
    }

    if (closedIds.length === 0) return;

    let history: Position[] = [];
    try {
      history = await this.client.getPositionHistory(30);
    } catch (e) {
      log.error("Не удалось получить историю позиций", e);
    }

    for (const id of closedIds) {
      const last = this.tracked.get(id)!;
      this.tracked.delete(id);

      const hist = history.find((h) => h.positionId === id);
      const pnl = hist?.realised ?? last.realised ?? 0;

      this.day.realizedPnl += pnl;
      if (pnl >= 0) this.day.wins += 1;
      else this.day.losses += 1;
      this.saveDay();

      for (const fn of this.onClosedCallbacks) fn(hist ?? last, pnl);
    }
  }

  /** Просадка за день в % от equity начала дня */
  dayDrawdownPct(): number {
    if (this.day.startEquity <= 0) return 0;
    return (-this.day.realizedPnl / this.day.startEquity) * 100;
  }
}
