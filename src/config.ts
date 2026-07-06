import fs from "node:fs";
import path from "node:path";

/**
 * Рантайм-настройки бота. Все меняются из Telegram и сохраняются в config/settings.json.
 */
export interface Settings {
  /** Master switch: включена ли торговля */
  tradingEnabled: boolean;

  /** % депозита, который теряется при срабатывании стопа (например 5 = 5%) */
  riskPct: number;
  /** Risk/Reward: тейк = стоп-дистанция x RR */
  rr: number;
  /** Потолок плеча */
  maxLeverage: number;
  /** Максимум одновременно открытых позиций */
  maxConcurrentPositions: number;
  /** Дневной лимит убытка в % от депозита на начало дня — при достижении торговля стопается */
  dailyLossLimitPct: number;

  /** Пауза между сделками (от НАЧАЛА сделки), случайная в диапазоне, сек */
  cooldownMinSec: number;
  cooldownMaxSec: number;

  /** Торгуемые пары (формат MEXC futures: BTC_USDT) */
  symbols: string[];
  /** Забаненные пары — не торгуются, даже если есть в symbols */
  bannedSymbols: string[];

  // ---- Параметры стратегии (плотности) ----
  /** Во сколько раз объём уровня должен превышать средний объём уровней стакана, чтобы считаться стеной */
  densityFactor: number;
  /** Минимальный размер стены в USDT */
  minWallNotionalUsd: number;
  /** Сколько секунд стена должна прожить, прежде чем от неё можно торговать (анти-спуфинг) */
  wallMinLifetimeSec: number;
  /** Насколько близко (в %) цена должна подойти к стене для входа */
  entryDistancePct: number;
  /** Запас стопа за стеной, % от цены */
  stopBufferPct: number;
  /** Имбаланс стакана bid/ask для лонга (и 1/x для шорта). 1 = выключено */
  imbalanceThreshold: number;
  /** Если стена съедена больше чем на этот % от максимума — сигнал отменяется */
  wallEatenCancelPct: number;
}

export const DEFAULT_SETTINGS: Settings = {
  tradingEnabled: false,

  riskPct: 5,
  rr: 1.5,
  maxLeverage: 50,
  maxConcurrentPositions: 1,
  dailyLossLimitPct: 15,

  cooldownMinSec: 20,
  cooldownMaxSec: 60,

  symbols: ["BTC_USDT", "ETH_USDT", "SOL_USDT"],
  bannedSymbols: [],

  densityFactor: 10,
  minWallNotionalUsd: 100_000,
  wallMinLifetimeSec: 30,
  entryDistancePct: 0.05,
  stopBufferPct: 0.12,
  imbalanceThreshold: 1.3,
  wallEatenCancelPct: 50,
};

const CONFIG_DIR = path.resolve(process.cwd(), "config");
const SETTINGS_PATH = path.join(CONFIG_DIR, "settings.json");

export class ConfigStore {
  private settings: Settings;
  private listeners: Array<(s: Settings) => void> = [];

  constructor() {
    this.settings = this.load();
  }

  private load(): Settings {
    try {
      if (fs.existsSync(SETTINGS_PATH)) {
        const raw = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf-8"));
        return { ...DEFAULT_SETTINGS, ...raw };
      }
    } catch (e) {
      console.error("[config] Не удалось прочитать settings.json, использую дефолты:", e);
    }
    return { ...DEFAULT_SETTINGS };
  }

  save(): void {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(this.settings, null, 2));
  }

  get(): Settings {
    return this.settings;
  }

  /** Обновить часть настроек и сохранить на диск */
  update(patch: Partial<Settings>): Settings {
    this.settings = { ...this.settings, ...patch };
    this.save();
    for (const fn of this.listeners) fn(this.settings);
    return this.settings;
  }

  onChange(fn: (s: Settings) => void): void {
    this.listeners.push(fn);
  }
}

export interface Env {
  mexcWebToken: string;
  telegramBotToken: string;
  telegramAdminId: number;
}

export function loadEnv(): Env {
  const mexcWebToken = process.env.MEXC_WEB_TOKEN ?? "";
  const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN ?? "";
  const telegramAdminId = Number(process.env.TELEGRAM_ADMIN_ID ?? 0);

  const missing: string[] = [];
  if (!mexcWebToken || mexcWebToken === "WEB...") missing.push("MEXC_WEB_TOKEN");
  if (!telegramBotToken) missing.push("TELEGRAM_BOT_TOKEN");
  if (!telegramAdminId) missing.push("TELEGRAM_ADMIN_ID");

  if (missing.length > 0) {
    throw new Error(
      `Не заданы переменные окружения: ${missing.join(", ")}. Скопируй .env.example в .env и заполни значения.`,
    );
  }

  return { mexcWebToken, telegramBotToken, telegramAdminId };
}
