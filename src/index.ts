import "dotenv/config";
import { ConfigStore, loadEnv } from "./config.js";
import { MexcClient } from "./mexc/client.js";
import { Trader } from "./engine/trader.js";
import { createTelegramBot } from "./telegram/bot.js";
import { log } from "./utils/logger.js";

async function main(): Promise<void> {
  console.log("=== MEXC Scalp Bot ===");

  const env = loadEnv();
  const config = new ConfigStore();
  const client = new MexcClient(env.mexcWebToken);

  // Проверяем web-токен
  log.info("Проверяю web-токен MEXC...");
  const auth = await client.verifyAuth();
  if (!auth.ok) {
    log.error(
      `Web-токен не работает (${auth.error}). ` +
        `Достань свежий токен из браузера (см. README) и обнови .env или используй /token в Telegram.`,
    );
  } else {
    const { equity, available } = await client.getBalance();
    // MEXC API возвращает числовые значения строками — приводим к number
    const equityNum = Number(equity ?? 0);
    const availableNum = Number(available ?? 0);
    if (Number.isNaN(equityNum) || Number.isNaN(availableNum)) {
      log.error(
        `Не удалось разобрать баланс. Ответ API: equity=${JSON.stringify(equity)}, available=${JSON.stringify(available)}`,
      );
    } else {
      log.info(`Токен OK. Баланс: ${equityNum.toFixed(2)} USDT (доступно ${availableNum.toFixed(2)})`);
    }
  }

  const trader = new Trader(client, config);
  const bot = createTelegramBot(env.telegramBotToken, env.telegramAdminId, config, client, trader);

  // Стартуем движок (маркет-дата собирается всегда; сделки — только при tradingEnabled)
  await trader.start();

  // Graceful shutdown
  const shutdown = () => {
    log.info("Остановка бота...");
    trader.stop();
    bot.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  log.info("Запускаю Telegram-бота...");
  await bot.api.sendMessage(
    env.telegramAdminId,
    `🤖 Бот запущен.\n` +
      `Токен MEXC: ${auth.ok ? "✅ работает" : "⚠️ НЕ работает — обнови через /token"}\n` +
      `Торговля: ${config.get().tradingEnabled ? "🟢 включена" : "🔴 выключена (включи в меню)"}\n\n` +
      `Открой /start для меню.`,
  ).catch((e) => log.error("Не удалось отправить стартовое сообщение (проверь TELEGRAM_ADMIN_ID)", e));

  await bot.start();
}

main().catch((e) => {
  console.error("Фатальная ошибка:", e);
  process.exit(1);
});
