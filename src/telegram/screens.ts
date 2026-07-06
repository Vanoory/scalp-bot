import { InlineKeyboard } from "grammy";
import type { Settings } from "../config.js";

/** Числовые настройки, редактируемые из Telegram: ключ -> подпись и границы */
export const NUMERIC_SETTINGS: Record<
  string,
  { label: string; min: number; max: number; hint?: string }
> = {
  riskPct: { label: "Риск на сделку, % депо", min: 0.1, max: 50 },
  rr: { label: "Risk/Reward", min: 0.2, max: 20 },
  maxLeverage: { label: "Макс. плечо", min: 1, max: 200 },
  maxConcurrentPositions: { label: "Макс. позиций одновременно", min: 1, max: 20 },
  dailyLossLimitPct: { label: "Дневной лимит убытка, %", min: 1, max: 100 },
  cooldownMinSec: { label: "Кулдаун мин, сек", min: 0, max: 3600 },
  cooldownMaxSec: { label: "Кулдаун макс, сек", min: 0, max: 7200 },
  densityFactor: { label: "Фактор плотности (x от среднего)", min: 2, max: 100 },
  minWallNotionalUsd: { label: "Мин. размер стены, USDT", min: 1000, max: 100_000_000 },
  wallMinLifetimeSec: { label: "Мин. жизнь стены, сек", min: 0, max: 3600 },
  entryDistancePct: { label: "Дистанция входа до стены, %", min: 0.005, max: 5 },
  stopBufferPct: { label: "Запас стопа за стеной, %", min: 0.01, max: 5 },
  imbalanceThreshold: { label: "Порог имбаланса (1 = выкл)", min: 1, max: 10 },
  wallEatenCancelPct: { label: "Отмена, если стена съедена на %", min: 5, max: 100 },
};

export function mainMenuText(s: Settings): string {
  return (
    `<b>MEXC Scalp Bot</b>\n\n` +
    `Торговля: <b>${s.tradingEnabled ? "🟢 ВКЛЮЧЕНА" : "🔴 ВЫКЛЮЧЕНА"}</b>\n` +
    `Риск: ${s.riskPct}% депо | RR: ${s.rr} | Плечо до ${s.maxLeverage}x\n` +
    `Кулдаун: ${s.cooldownMinSec}-${s.cooldownMaxSec}с | Позиций макс: ${s.maxConcurrentPositions}\n` +
    `Пары: ${s.symbols.filter((x) => !s.bannedSymbols.includes(x)).join(", ") || "нет"}\n` +
    (s.bannedSymbols.length > 0 ? `Забанены: ${s.bannedSymbols.join(", ")}\n` : "")
  );
}

export function mainMenuKeyboard(s: Settings): InlineKeyboard {
  return new InlineKeyboard()
    .text(s.tradingEnabled ? "⏹ Стоп торговли" : "▶️ Старт торговли", "toggle_trading")
    .text("🛑 Kill-switch", "kill_switch")
    .row()
    .text("📊 Статус", "status")
    .text("⚙️ Настройки", "settings")
    .row()
    .text("🪙 Монеты", "coins")
    .text("🧱 Стены", "walls");
}

export function settingsText(s: Settings): string {
  const lines = Object.entries(NUMERIC_SETTINGS).map(([key, meta]) => {
    const value = (s as any)[key];
    return `• ${meta.label}: <b>${value}</b>`;
  });
  return `<b>Настройки</b>\n\n${lines.join("\n")}\n\nНажми на параметр, чтобы изменить:`;
}

export function settingsKeyboard(): InlineKeyboard {
  const kb = new InlineKeyboard();
  const keys = Object.keys(NUMERIC_SETTINGS);
  for (let i = 0; i < keys.length; i += 2) {
    kb.text(NUMERIC_SETTINGS[keys[i]].label, `edit:${keys[i]}`);
    if (keys[i + 1]) kb.text(NUMERIC_SETTINGS[keys[i + 1]].label, `edit:${keys[i + 1]}`);
    kb.row();
  }
  kb.text("« Меню", "menu");
  return kb;
}

export function coinsText(s: Settings): string {
  const active = s.symbols.filter((x) => !s.bannedSymbols.includes(x));
  return (
    `<b>Монеты</b>\n\n` +
    `Торгуются: ${active.join(", ") || "нет"}\n` +
    `Забанены: ${s.bannedSymbols.join(", ") || "нет"}\n\n` +
    `Команды:\n` +
    `<code>/add BTC_USDT</code> — добавить пару\n` +
    `<code>/remove BTC_USDT</code> — убрать пару\n` +
    `<code>/ban BTC_USDT</code> — забанить\n` +
    `<code>/unban BTC_USDT</code> — разбанить\n\n` +
    `Или нажми на пару, чтобы забанить/разбанить:`
  );
}

export function coinsKeyboard(s: Settings): InlineKeyboard {
  const kb = new InlineKeyboard();
  const all = [...new Set([...s.symbols, ...s.bannedSymbols])];
  for (let i = 0; i < all.length; i += 2) {
    const mk = (sym: string) => {
      const banned = s.bannedSymbols.includes(sym);
      kb.text(`${banned ? "🚫" : "✅"} ${sym}`, `toggleban:${sym}`);
    };
    mk(all[i]);
    if (all[i + 1]) mk(all[i + 1]);
    kb.row();
  }
  kb.text("« Меню", "menu");
  return kb;
}

export function backToMenuKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text("« Меню", "menu");
}
