import type { ConfigStore } from "../config.js";
import type { MexcClient } from "../mexc/client.js";
import { MarketDataFeed } from "../mexc/marketData.js";
import { DensityTracker } from "../strategy/densityTracker.js";
import { findSignal, type TradeSignal } from "../strategy/signals.js";
import { calcPositionSizing, roundPrice } from "../strategy/risk.js";
import { Cooldown } from "./cooldown.js";
import { PositionsTracker } from "./positions.js";
import { log } from "../utils/logger.js";

const SIGNAL_CHECK_INTERVAL_MS = 1_000;
const POSITIONS_POLL_INTERVAL_MS = 5_000;

/**
 * Торговый движок: связывает маркет-дату, стратегию, риск-менеджмент и биржу.
 */
export class Trader {
  readonly feed = new MarketDataFeed();
  readonly cooldown: Cooldown;
  readonly positions: PositionsTracker;

  private trackers = new Map<string, DensityTracker>();
  private signalTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private opening = false;
  private started = false;
  /** Причина, по которой торговля была автоматически остановлена (дневной лимит) */
  dailyLimitHit = false;

  constructor(
    private client: MexcClient,
    private config: ConfigStore,
  ) {
    this.cooldown = new Cooldown(() => config.get());
    this.positions = new PositionsTracker(client);

    this.feed.on("depth", (snap) => this.trackers.get(snap.symbol)?.onDepth(snap));
    this.feed.on("trade", (t) => this.trackers.get(t.symbol)?.onTrade(t));

    this.positions.onClosed((pos, pnl) => {
      const emoji = pnl >= 0 ? "✅" : "🔴";
      log.notify(
        `${emoji} Позиция закрыта: ${pos.symbol} ${pos.positionType === 1 ? "LONG" : "SHORT"}\n` +
          `PnL: ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT\n` +
          `За день: ${this.fmtDayStats()}`,
      );
      this.checkDailyLimit();
    });

    // При изменении списка пар — обновляем подписки
    config.onChange(() => {
      if (this.started) this.syncSymbols();
    });
  }

  /** Активные пары = symbols минус bannedSymbols */
  activeSymbols(): string[] {
    const s = this.config.get();
    const banned = new Set(s.bannedSymbols);
    return s.symbols.filter((sym) => !banned.has(sym));
  }

  private async syncSymbols(): Promise<void> {
    const active = this.activeSymbols();
    // Создаём трекеры для новых пар
    for (const sym of active) {
      if (!this.trackers.has(sym)) {
        try {
          const contract = await this.client.getContract(sym);
          this.trackers.set(sym, new DensityTracker(sym, contract.contractSize, () => this.config.get()));
        } catch (e) {
          log.error(`Не удалось получить контракт ${sym}`, e);
        }
      }
    }
    // Убираем трекеры удалённых/забаненных пар
    for (const sym of this.trackers.keys()) {
      if (!active.includes(sym)) this.trackers.delete(sym);
    }
    this.feed.setSymbols([...this.trackers.keys()]);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    await this.positions.init();

    const active = this.activeSymbols();
    for (const sym of active) {
      try {
        const contract = await this.client.getContract(sym);
        this.trackers.set(sym, new DensityTracker(sym, contract.contractSize, () => this.config.get()));
      } catch (e) {
        log.error(`Не удалось получить контракт ${sym} — пара пропущена`, e);
      }
    }
    this.feed.start([...this.trackers.keys()]);

    this.signalTimer = setInterval(() => {
      this.tick().catch((e) => log.error("Ошибка торгового цикла", e));
    }, SIGNAL_CHECK_INTERVAL_MS);

    this.pollTimer = setInterval(() => {
      this.positions.poll().catch((e) => log.error("Ошибка поллинга позиций", e));
    }, POSITIONS_POLL_INTERVAL_MS);

    log.info(`Движок запущен. Пары: ${[...this.trackers.keys()].join(", ")}`);
  }

  stop(): void {
    this.started = false;
    if (this.signalTimer) clearInterval(this.signalTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.signalTimer = null;
    this.pollTimer = null;
    this.feed.stop();
    for (const t of this.trackers.values()) t.reset();
  }

  /** Kill-switch: стоп торговли + закрыть все позиции + снять все ордера */
  async killSwitch(): Promise<string> {
    this.config.update({ tradingEnabled: false });
    const open = await this.client.getOpenPositions();
    const results: string[] = [];
    for (const pos of open) {
      try {
        await this.client.cancelAllOrders(pos.symbol);
        const res = await this.client.closePosition(pos);
        results.push(`${pos.symbol}: ${res.success ? "закрыта" : `ошибка ${res.code}`}`);
      } catch (e: any) {
        results.push(`${pos.symbol}: ошибка ${e?.message ?? e}`);
      }
    }
    try {
      await this.client.cancelAllOrders();
    } catch {
      // ignore
    }
    return results.length > 0 ? results.join("\n") : "Открытых позиций не было";
  }

  private checkDailyLimit(): void {
    const s = this.config.get();
    const dd = this.positions.dayDrawdownPct();
    if (s.tradingEnabled && dd >= s.dailyLossLimitPct) {
      this.dailyLimitHit = true;
      this.config.update({ tradingEnabled: false });
      log.notify(
        `🛑 ДНЕВНОЙ ЛИМИТ УБЫТКА: просадка ${dd.toFixed(1)}% >= ${s.dailyLossLimitPct}%.\n` +
          `Торговля остановлена до ручного включения.`,
      );
    }
  }

  /** Основной тик: ищем сигнал и открываем сделку */
  private async tick(): Promise<void> {
    const s = this.config.get();
    if (!s.tradingEnabled || this.opening) return;
    if (this.cooldown.isActive()) return;
    if (this.positions.trackedCount() >= s.maxConcurrentPositions) return;

    for (const tracker of this.trackers.values()) {
      if (this.positions.hasSymbol(tracker.symbol)) continue;

      const signal = findSignal(tracker, s);
      if (signal) {
        await this.openTrade(signal);
        return; // одна сделка за тик
      }
    }
  }

  private async openTrade(signal: TradeSignal): Promise<void> {
    this.opening = true;
    try {
      const s = this.config.get();
      const contract = await this.client.getContract(signal.symbol);
      const { equity, available } = await this.client.getBalance();

      const result = calcPositionSizing(signal, contract, equity, available, s);
      if (!result.ok) {
        log.warn(`Сигнал ${signal.symbol} ${signal.direction} отклонён: ${result.error}`);
        return;
      }
      const { vol, leverage, marginUsd, notionalUsd, riskUsd, stopDistPct } = result.sizing;

      const stopLossPrice = roundPrice(signal.stopPrice, contract);
      const takeProfitPrice = roundPrice(signal.takeProfitPrice, contract);

      // Кулдаун стартует от НАЧАЛА сделки
      const cooldownSec = this.cooldown.startFromTradeOpen();

      const res = await this.client.submitOrder({
        symbol: signal.symbol,
        price: signal.entryPrice,
        vol,
        leverage,
        side: signal.direction === "long" ? 1 : 3, // 1 = open long, 3 = open short
        type: 5, // market
        openType: 1, // isolated
        stopLossPrice,
        takeProfitPrice,
      });

      if (!res.success) {
        log.notify(
          `⚠️ Ошибка открытия ${signal.symbol} ${signal.direction.toUpperCase()}: ` +
            `code=${res.code} ${res.message ?? ""}`,
        );
        return;
      }

      log.notify(
        `📈 Открыта сделка: ${signal.symbol} ${signal.direction.toUpperCase()}\n` +
          `Вход: ~${signal.entryPrice}\n` +
          `Стоп: ${stopLossPrice} (${stopDistPct.toFixed(3)}%, риск $${riskUsd.toFixed(2)} = ${s.riskPct}% депо)\n` +
          `Тейк: ${takeProfitPrice} (RR ${s.rr})\n` +
          `Объём: ${vol} контр. ($${notionalUsd.toFixed(0)}), плечо ${leverage}x, маржа $${marginUsd.toFixed(2)}\n` +
          `Сигнал: ${signal.reason}\n` +
          `Кулдаун: ${cooldownSec}с`,
      );

      // Регистрируем позицию (poll подтянет positionId)
      this.positions.noteTradeOpened();
      setTimeout(() => {
        this.positions.poll().catch(() => {});
      }, 2_000);
    } catch (e: any) {
      log.notify(`⚠️ Ошибка при открытии сделки ${signal.symbol}: ${e?.message ?? e}`);
    } finally {
      this.opening = false;
    }
  }

  fmtDayStats(): string {
    const d = this.positions.getDayStats();
    return `${d.trades} сделок, ${d.wins}W/${d.losses}L, PnL ${d.realizedPnl >= 0 ? "+" : ""}${d.realizedPnl.toFixed(2)} USDT`;
  }

  /** Сводка активных стен для /status */
  wallsSummary(): string {
    const lines: string[] = [];
    for (const t of this.trackers.values()) {
      const walls = t.getQualifiedWalls();
      for (const w of walls.slice(0, 3)) {
        lines.push(
          `${t.symbol} ${w.side === "bid" ? "BID" : "ASK"} @ ${w.price} ` +
            `($${(w.notionalUsd / 1000).toFixed(0)}K, ${Math.round((Date.now() - w.firstSeen) / 1000)}с)`,
        );
      }
    }
    return lines.length > 0 ? lines.join("\n") : "Квалифицированных стен нет";
  }
}
