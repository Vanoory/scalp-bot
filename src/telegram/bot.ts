import { Bot, type Context } from "grammy";
import type { ConfigStore } from "../config.js";
import type { MexcClient } from "../mexc/client.js";
import type { Trader } from "../engine/trader.js";
import { log, setNotifier } from "../utils/logger.js";
import {
  NUMERIC_SETTINGS,
  mainMenuText,
  mainMenuKeyboard,
  settingsText,
  settingsKeyboard,
  coinsText,
  coinsKeyboard,
  backToMenuKeyboard,
} from "./screens.js";

/**
 * Telegram-бот управления. Доступ только у TELEGRAM_ADMIN_ID.
 */
export function createTelegramBot(
  token: string,
  adminId: number,
  config: ConfigStore,
  client: MexcClient,
  trader: Trader,
): Bot {
  const bot = new Bot(token);

  // Ожидание ввода числа для настройки: chatId -> ключ настройки
  let pendingEdit: string | null = null;

  // ---- Доступ только для админа ----
  bot.use(async (ctx, next) => {
    if (ctx.from?.id !== adminId) {
      if (ctx.message) await ctx.reply("Доступ запрещён.");
      return;
    }
    await next();
  });

  // Подключаем уведомления логгера к Telegram
  setNotifier((text) => {
    bot.api.sendMessage(adminId, text).catch((e) => {
      console.error("Не удалось отправить сообщение в Telegram:", e?.message ?? e);
    });
  });

  const showMenu = async (ctx: Context, edit = false) => {
    const s = config.get();
    const opts = { parse_mode: "HTML" as const, reply_markup: mainMenuKeyboard(s) };
    if (edit && ctx.callbackQuery) {
      await ctx.editMessageText(mainMenuText(s), opts).catch(() => {});
    } else {
      await ctx.reply(mainMenuText(s), opts);
    }
  };

  // ---- Команды ----
  bot.command("start", async (ctx) => {
    pendingEdit = null;
    await showMenu(ctx);
  });

  bot.command("menu", async (ctx) => {
    pendingEdit = null;
    await showMenu(ctx);
  });

  bot.command("token", async (ctx) => {
    const newToken = ctx.match?.trim();
    if (!newToken || !newToken.startsWith("WEB")) {
      await ctx.reply("Использование: /token WEB...\n(токен из браузера, начинается с WEB)");
      return;
    }
    client.setToken(newToken);
    const check = await client.verifyAuth();
    if (check.ok) {
      await ctx.reply("✅ Токен обновлён и работает.");
    } else {
      await ctx.reply(`⚠️ Токен обновлён, но проверка не прошла: ${check.error}`);
    }
  });

  const symbolFromArg = (arg: string | undefined): string | null => {
    if (!arg) return null;
    let sym = arg.trim().toUpperCase();
    if (!sym.includes("_")) sym = `${sym}_USDT`;
    return sym;
  };

  bot.command("add", async (ctx) => {
    const sym = symbolFromArg(ctx.match);
    if (!sym) return void (await ctx.reply("Использование: /add BTC_USDT"));
    if (!(await client.symbolExists(sym))) {
      return void (await ctx.reply(`Пара ${sym} не найдена на MEXC Futures.`));
    }
    const s = config.get();
    if (!s.symbols.includes(sym)) {
      config.update({ symbols: [...s.symbols, sym] });
    }
    await ctx.reply(`✅ ${sym} добавлена. Активные пары: ${trader.activeSymbols().join(", ")}`);
  });

  bot.command("remove", async (ctx) => {
    const sym = symbolFromArg(ctx.match);
    if (!sym) return void (await ctx.reply("Использование: /remove BTC_USDT"));
    const s = config.get();
    config.update({ symbols: s.symbols.filter((x) => x !== sym) });
    await ctx.reply(`✅ ${sym} убрана. Активные пары: ${trader.activeSymbols().join(", ") || "нет"}`);
  });

  bot.command("ban", async (ctx) => {
    const sym = symbolFromArg(ctx.match);
    if (!sym) return void (await ctx.reply("Использование: /ban BTC_USDT"));
    const s = config.get();
    if (!s.bannedSymbols.includes(sym)) {
      config.update({ bannedSymbols: [...s.bannedSymbols, sym] });
    }
    await ctx.reply(`🚫 ${sym} забанена.`);
  });

  bot.command("unban", async (ctx) => {
    const sym = symbolFromArg(ctx.match);
    if (!sym) return void (await ctx.reply("Использование: /unban BTC_USDT"));
    const s = config.get();
    config.update({ bannedSymbols: s.bannedSymbols.filter((x) => x !== sym) });
    await ctx.reply(`✅ ${sym} разбанена.`);
  });

  // ---- Callback-кнопки ----
  bot.callbackQuery("menu", async (ctx) => {
    pendingEdit = null;
    await ctx.answerCallbackQuery();
    await showMenu(ctx, true);
  });

  bot.callbackQuery("toggle_trading", async (ctx) => {
    const s = config.get();
    const next = !s.tradingEnabled;
    if (next) trader.dailyLimitHit = false;
    config.update({ tradingEnabled: next });
    await ctx.answerCallbackQuery({ text: next ? "Торговля включена" : "Торговля выключена" });
    log.info(`Торговля ${next ? "ВКЛЮЧЕНА" : "ВЫКЛЮЧЕНА"} через Telegram`);
    await showMenu(ctx, true);
  });

  bot.callbackQuery("kill_switch", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Выполняю kill-switch..." });
    const result = await trader.killSwitch();
    await ctx.reply(`🛑 Kill-switch выполнен. Торговля выключена.\n${result}`, {
      reply_markup: backToMenuKeyboard(),
    });
  });

  bot.callbackQuery("status", async (ctx) => {
    await ctx.answerCallbackQuery();
    try {
      const { equity, available } = await client.getBalance();
      const positions = await client.getOpenPositions();
      const s = config.get();

      let posText = "нет";
      if (positions.length > 0) {
        posText = positions
          .map(
            (p) =>
              `${p.symbol} ${p.positionType === 1 ? "LONG" : "SHORT"} x${p.leverage} ` +
              `вход ${p.openAvgPrice}, объём ${p.holdVol}, ликв. ${p.liquidatePrice}`,
          )
          .join("\n");
      }

      const cooldownText = trader.cooldown.isActive()
        ? `${trader.cooldown.remainingSec()}с осталось`
        : "нет";

      await ctx.reply(
        `<b>Статус</b>\n\n` +
          `Баланс: <b>${equity.toFixed(2)} USDT</b> (доступно ${available.toFixed(2)})\n` +
          `Торговля: ${s.tradingEnabled ? "🟢 включена" : "🔴 выключена"}\n` +
          `Кулдаун: ${cooldownText}\n` +
          `За день: ${trader.fmtDayStats()}\n` +
          `Просадка дня: ${trader.positions.dayDrawdownPct().toFixed(1)}% (лимит ${s.dailyLossLimitPct}%)\n\n` +
          `<b>Открытые позиции:</b>\n${posText}`,
        { parse_mode: "HTML", reply_markup: backToMenuKeyboard() },
      );
    } catch (e: any) {
      await ctx.reply(`Ошибка получения статуса: ${e?.message ?? e}\nВозможно, протух web-токен — обнови через /token`);
    }
  });

  bot.callbackQuery("walls", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.reply(`<b>Активные стены</b>\n\n${trader.wallsSummary()}`, {
      parse_mode: "HTML",
      reply_markup: backToMenuKeyboard(),
    });
  });

  bot.callbackQuery("settings", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(settingsText(config.get()), {
      parse_mode: "HTML",
      reply_markup: settingsKeyboard(),
    }).catch(() => {});
  });

  bot.callbackQuery("coins", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(coinsText(config.get()), {
      parse_mode: "HTML",
      reply_markup: coinsKeyboard(config.get()),
    }).catch(() => {});
  });

  bot.callbackQuery(/^toggleban:(.+)$/, async (ctx) => {
    const sym = ctx.match[1];
    const s = config.get();
    if (s.bannedSymbols.includes(sym)) {
      config.update({ bannedSymbols: s.bannedSymbols.filter((x) => x !== sym) });
      await ctx.answerCallbackQuery({ text: `${sym} разбанена` });
    } else {
      config.update({ bannedSymbols: [...s.bannedSymbols, sym] });
      await ctx.answerCallbackQuery({ text: `${sym} забанена` });
    }
    await ctx.editMessageText(coinsText(config.get()), {
      parse_mode: "HTML",
      reply_markup: coinsKeyboard(config.get()),
    }).catch(() => {});
  });

  bot.callbackQuery(/^edit:(.+)$/, async (ctx) => {
    const key = ctx.match[1];
    const meta = NUMERIC_SETTINGS[key];
    if (!meta) return void (await ctx.answerCallbackQuery());
    pendingEdit = key;
    await ctx.answerCallbackQuery();
    const current = (config.get() as any)[key];
    await ctx.reply(
      `Введи новое значение для «${meta.label}»\n` +
        `Текущее: ${current}\nДиапазон: ${meta.min} — ${meta.max}`,
    );
  });

  // ---- Ввод числа для настройки ----
  bot.on("message:text", async (ctx) => {
    if (!pendingEdit) return;
    const key = pendingEdit;
    const meta = NUMERIC_SETTINGS[key];
    const value = Number(ctx.message.text.replace(",", "."));

    if (!Number.isFinite(value) || value < meta.min || value > meta.max) {
      await ctx.reply(`Некорректное значение. Введи число от ${meta.min} до ${meta.max}.`);
      return;
    }

    // Валидация связки cooldownMin/Max
    const s = config.get();
    if (key === "cooldownMinSec" && value > s.cooldownMaxSec) {
      await ctx.reply(`Мин. кулдаун не может быть больше макс. (${s.cooldownMaxSec}с).`);
      return;
    }
    if (key === "cooldownMaxSec" && value < s.cooldownMinSec) {
      await ctx.reply(`Макс. кулдаун не может быть меньше мин. (${s.cooldownMinSec}с).`);
      return;
    }

    pendingEdit = null;
    config.update({ [key]: value } as any);
    await ctx.reply(`✅ «${meta.label}» = ${value}`, { reply_markup: backToMenuKeyboard() });
  });

  bot.catch((err) => {
    log.error("Ошибка Telegram-бота", err.error);
  });

  return bot;
}
