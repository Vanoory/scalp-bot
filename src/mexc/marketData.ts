import WebSocket from "ws";
import { EventEmitter } from "node:events";
import { log } from "../utils/logger.js";

/** Уровень стакана: [цена, объём в контрактах, число ордеров] */
export type BookLevel = [number, number, number?];

export interface DepthSnapshot {
  symbol: string;
  bids: BookLevel[]; // отсортированы от лучшей (высокой) цены вниз
  asks: BookLevel[]; // отсортированы от лучшей (низкой) цены вверх
  timestamp: number;
}

export interface Trade {
  symbol: string;
  price: number;
  vol: number;
  /** 1 = покупка (market buy), 2 = продажа (market sell) */
  side: 1 | 2;
  timestamp: number;
}

const WS_URL = "wss://contract.mexc.com/edge";
const PING_INTERVAL_MS = 15_000;
const RECONNECT_DELAY_MS = 5_000;

/**
 * Публичный WebSocket маркет-даты MEXC Futures (стакан + лента сделок).
 * Авторизация не нужна. Свой клиент, т.к. SDK теряет символ в пуш-сообщениях.
 *
 * События:
 *  - "depth" (DepthSnapshot)
 *  - "trade" (Trade)
 *  - "connected" / "disconnected"
 */
export class MarketDataFeed extends EventEmitter {
  private ws: WebSocket | null = null;
  private symbols = new Set<string>();
  private pingTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  /** Запустить подключение */
  start(symbols: string[]): void {
    this.stopped = false;
    this.symbols = new Set(symbols);
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.cleanup();
    this.ws?.close();
    this.ws = null;
  }

  /** Обновить список подписанных пар на лету */
  setSymbols(symbols: string[]): void {
    const next = new Set(symbols);
    if (this.ws?.readyState === WebSocket.OPEN) {
      for (const s of this.symbols) {
        if (!next.has(s)) this.unsubscribeSymbol(s);
      }
      for (const s of next) {
        if (!this.symbols.has(s)) this.subscribeSymbol(s);
      }
    }
    this.symbols = next;
  }

  private connect(): void {
    if (this.stopped) return;
    log.info(`WS маркет-дата: подключаюсь (${[...this.symbols].join(", ")})`);
    this.ws = new WebSocket(WS_URL);

    this.ws.on("open", () => {
      log.info("WS маркет-дата: подключено");
      this.emit("connected");
      for (const s of this.symbols) this.subscribeSymbol(s);
      this.pingTimer = setInterval(() => {
        this.send({ method: "ping" });
      }, PING_INTERVAL_MS);
    });

    this.ws.on("message", (raw) => {
      try {
        this.handleMessage(JSON.parse(raw.toString()));
      } catch {
        // игнорируем нераспарсенные сообщения
      }
    });

    this.ws.on("close", () => {
      this.cleanup();
      this.emit("disconnected");
      if (!this.stopped) {
        log.warn(`WS маркет-дата: соединение закрыто, реконнект через ${RECONNECT_DELAY_MS / 1000}с`);
        this.reconnectTimer = setTimeout(() => this.connect(), RECONNECT_DELAY_MS);
      }
    });

    this.ws.on("error", (err) => {
      log.error("WS маркет-дата: ошибка", err.message);
      this.ws?.close();
    });
  }

  private cleanup(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.pingTimer = null;
    this.reconnectTimer = null;
  }

  private send(msg: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private subscribeSymbol(symbol: string): void {
    this.send({ method: "sub.depth.full", param: { symbol, limit: 20 } });
    this.send({ method: "sub.deal", param: { symbol } });
  }

  private unsubscribeSymbol(symbol: string): void {
    this.send({ method: "unsub.depth.full", param: { symbol } });
    this.send({ method: "unsub.deal", param: { symbol } });
  }

  private handleMessage(msg: any): void {
    const channel: string = msg?.channel ?? "";
    const symbol: string = msg?.symbol ?? "";

    if (channel === "push.depth.full" && msg.data && symbol) {
      const snapshot: DepthSnapshot = {
        symbol,
        bids: (msg.data.bids ?? []) as BookLevel[],
        asks: (msg.data.asks ?? []) as BookLevel[],
        timestamp: msg.ts ?? Date.now(),
      };
      this.emit("depth", snapshot);
      return;
    }

    if (channel === "push.deal" && msg.data && symbol) {
      const deals = Array.isArray(msg.data) ? msg.data : [msg.data];
      for (const d of deals) {
        const trade: Trade = {
          symbol,
          price: Number(d.p),
          vol: Number(d.v),
          side: d.T === 2 ? 2 : 1,
          timestamp: d.t ?? Date.now(),
        };
        if (Number.isFinite(trade.price) && Number.isFinite(trade.vol)) {
          this.emit("trade", trade);
        }
      }
    }
  }
}
