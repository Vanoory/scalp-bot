import type { DepthSnapshot, Trade } from "../mexc/marketData.js";
import type { Settings } from "../config.js";

/** Отслеживаемая стена (плотность) в стакане */
export interface Wall {
  symbol: string;
  side: "bid" | "ask";
  price: number;
  /** Текущий объём (контракты) */
  vol: number;
  /** Максимальный объём, который видели на этом уровне */
  maxVol: number;
  /** Когда уровень впервые квалифицировался как стена */
  firstSeen: number;
  /** Сколько рыночного объёма стена впитала (сделки по её цене), контракты */
  absorbedVol: number;
  /** Нотионал стены в USDT (по contractSize) */
  notionalUsd: number;
}

export interface BookState {
  symbol: string;
  bids: Array<{ price: number; vol: number }>;
  asks: Array<{ price: number; vol: number }>;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  /** Имбаланс: сумма объёма бидов / сумма объёма асков (топ уровней) */
  imbalance: number;
  updatedAt: number;
}

/**
 * Следит за стаканом одной пары: детектит плотности (стены), ведёт их историю
 * жизни (анти-спуфинг) и учитывает впитывание рыночных ордеров (absorption).
 */
export class DensityTracker {
  private book: BookState | null = null;
  private walls = new Map<string, Wall>(); // key = side:price

  constructor(
    public readonly symbol: string,
    private contractSize: number,
    private getSettings: () => Settings,
  ) {}

  private key(side: "bid" | "ask", price: number): string {
    return `${side}:${price}`;
  }

  getBook(): BookState | null {
    return this.book;
  }

  /** Актуальные стены, прошедшие фильтр по возрасту */
  getQualifiedWalls(): Wall[] {
    const s = this.getSettings();
    const now = Date.now();
    return [...this.walls.values()].filter(
      (w) => (now - w.firstSeen) / 1000 >= s.wallMinLifetimeSec,
    );
  }

  getAllWalls(): Wall[] {
    return [...this.walls.values()];
  }

  onDepth(snap: DepthSnapshot): void {
    const s = this.getSettings();

    const bids = snap.bids.map((l) => ({ price: l[0], vol: l[1] }));
    const asks = snap.asks.map((l) => ({ price: l[0], vol: l[1] }));
    if (bids.length === 0 || asks.length === 0) return;

    const bestBid = bids[0].price;
    const bestAsk = asks[0].price;
    const midPrice = (bestBid + bestAsk) / 2;

    const bidVolSum = bids.reduce((a, l) => a + l.vol, 0);
    const askVolSum = asks.reduce((a, l) => a + l.vol, 0);
    const imbalance = askVolSum > 0 ? bidVolSum / askVolSum : 1;

    this.book = { symbol: this.symbol, bids, asks, bestBid, bestAsk, midPrice, imbalance, updatedAt: snap.timestamp };

    // Средний объём уровня (по обеим сторонам) — база для densityFactor
    const allLevels = [...bids, ...asks];
    const avgVol = allLevels.reduce((a, l) => a + l.vol, 0) / allLevels.length;
    if (avgVol <= 0) return;

    const seen = new Set<string>();

    const processSide = (levels: Array<{ price: number; vol: number }>, side: "bid" | "ask") => {
      for (const lvl of levels) {
        const notionalUsd = lvl.vol * this.contractSize * lvl.price;
        const isWall = lvl.vol >= s.densityFactor * avgVol && notionalUsd >= s.minWallNotionalUsd;
        const k = this.key(side, lvl.price);

        if (isWall) {
          seen.add(k);
          const existing = this.walls.get(k);
          if (existing) {
            existing.vol = lvl.vol;
            existing.maxVol = Math.max(existing.maxVol, lvl.vol);
            existing.notionalUsd = notionalUsd;
          } else {
            this.walls.set(k, {
              symbol: this.symbol,
              side,
              price: lvl.price,
              vol: lvl.vol,
              maxVol: lvl.vol,
              firstSeen: Date.now(),
              absorbedVol: 0,
              notionalUsd,
            });
          }
        } else {
          // Уровень в стакане, но больше не стена (объём сняли) — забываем.
          // Это и есть анти-спуфинг: исчезающие стены сбрасывают firstSeen.
          if (this.walls.has(k) && this.walls.get(k)!.vol > 0 && !isWall) {
            this.walls.delete(k);
          }
        }
      }
    };

    processSide(bids, "bid");
    processSide(asks, "ask");

    // Стены, ушедшие из видимой части стакана, удаляем
    for (const k of this.walls.keys()) {
      if (!seen.has(k)) this.walls.delete(k);
    }
  }

  onTrade(trade: Trade): void {
    // Absorption: рыночная продажа в bid-стену / рыночная покупка в ask-стену
    const side: "bid" | "ask" = trade.side === 2 ? "bid" : "ask";
    const wall = this.walls.get(this.key(side, trade.price));
    if (wall) {
      wall.absorbedVol += trade.vol;
    }
  }

  reset(): void {
    this.book = null;
    this.walls.clear();
  }
}
