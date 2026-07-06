import type { Settings } from "../config.js";
import type { DensityTracker, Wall } from "./densityTracker.js";

export interface TradeSignal {
  symbol: string;
  direction: "long" | "short";
  /** Ориентировочная цена входа (текущий best bid/ask) */
  entryPrice: number;
  /** Цена стопа (за стеной с запасом) */
  stopPrice: number;
  /** Цена тейка по RR */
  takeProfitPrice: number;
  /** Стена, от которой торгуем */
  wall: Wall;
  reason: string;
}

/**
 * Генерация сигнала «отбой от плотности»:
 *  - лонг: крупная bid-стена чуть ниже цены, цена подошла ближе entryDistancePct,
 *    стена живёт >= wallMinLifetimeSec, не съедена, имбаланс в сторону покупок;
 *  - шорт: зеркально от ask-стены.
 */
export function findSignal(tracker: DensityTracker, settings: Settings): TradeSignal | null {
  const book = tracker.getBook();
  if (!book) return null;

  // Стакан должен быть свежим (не старше 5 секунд)
  if (Date.now() - book.updatedAt > 5_000) return null;

  const walls = tracker.getQualifiedWalls();
  if (walls.length === 0) return null;

  const s = settings;
  const mid = book.midPrice;

  // Ближайшая к цене квалифицированная стена с каждой стороны
  const bidWalls = walls
    .filter((w) => w.side === "bid" && w.price < mid)
    .sort((a, b) => b.price - a.price);
  const askWalls = walls
    .filter((w) => w.side === "ask" && w.price > mid)
    .sort((a, b) => a.price - b.price);

  // ---- Лонг от bid-стены ----
  const bidWall = bidWalls[0];
  if (bidWall) {
    const distPct = ((book.bestBid - bidWall.price) / mid) * 100;
    const eatenPct = bidWall.maxVol > 0 ? (1 - bidWall.vol / bidWall.maxVol) * 100 : 0;
    const imbalanceOk = s.imbalanceThreshold <= 1 || book.imbalance >= s.imbalanceThreshold;

    if (distPct >= 0 && distPct <= s.entryDistancePct && eatenPct < s.wallEatenCancelPct && imbalanceOk) {
      const entryPrice = book.bestAsk; // вход маркетом — берём по асе
      const stopPrice = bidWall.price * (1 - s.stopBufferPct / 100);
      const stopDist = entryPrice - stopPrice;
      if (stopDist > 0) {
        const takeProfitPrice = entryPrice + stopDist * s.rr;
        return {
          symbol: tracker.symbol,
          direction: "long",
          entryPrice,
          stopPrice,
          takeProfitPrice,
          wall: bidWall,
          reason:
            `bid-стена $${fmt(bidWall.notionalUsd)} @ ${bidWall.price}, ` +
            `жизнь ${Math.round((Date.now() - bidWall.firstSeen) / 1000)}с, ` +
            `съедено ${eatenPct.toFixed(0)}%, имбаланс ${book.imbalance.toFixed(2)}`,
        };
      }
    }
  }

  // ---- Шорт от ask-стены ----
  const askWall = askWalls[0];
  if (askWall) {
    const distPct = ((askWall.price - book.bestAsk) / mid) * 100;
    const eatenPct = askWall.maxVol > 0 ? (1 - askWall.vol / askWall.maxVol) * 100 : 0;
    const imbalanceOk = s.imbalanceThreshold <= 1 || book.imbalance <= 1 / s.imbalanceThreshold;

    if (distPct >= 0 && distPct <= s.entryDistancePct && eatenPct < s.wallEatenCancelPct && imbalanceOk) {
      const entryPrice = book.bestBid;
      const stopPrice = askWall.price * (1 + s.stopBufferPct / 100);
      const stopDist = stopPrice - entryPrice;
      if (stopDist > 0) {
        const takeProfitPrice = entryPrice - stopDist * s.rr;
        if (takeProfitPrice > 0) {
          return {
            symbol: tracker.symbol,
            direction: "short",
            entryPrice,
            stopPrice,
            takeProfitPrice,
            wall: askWall,
            reason:
              `ask-стена $${fmt(askWall.notionalUsd)} @ ${askWall.price}, ` +
              `жизнь ${Math.round((Date.now() - askWall.firstSeen) / 1000)}с, ` +
              `съедено ${eatenPct.toFixed(0)}%, имбаланс ${book.imbalance.toFixed(2)}`,
          };
        }
      }
    }
  }

  return null;
}

function fmt(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K`;
  return n.toFixed(0);
}
