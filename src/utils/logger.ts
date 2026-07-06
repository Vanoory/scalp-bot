/**
 * Простой логгер: консоль + опциональная отправка важных сообщений в Telegram.
 * Telegram-notifier подключается позже через setNotifier, чтобы избежать циклических зависимостей.
 */

type Notifier = (text: string) => void;

let notifier: Notifier | null = null;

export function setNotifier(fn: Notifier): void {
  notifier = fn;
}

function ts(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

export const log = {
  info(msg: string): void {
    console.log(`[${ts()}] INFO  ${msg}`);
  },
  warn(msg: string): void {
    console.warn(`[${ts()}] WARN  ${msg}`);
  },
  error(msg: string, err?: unknown): void {
    console.error(`[${ts()}] ERROR ${msg}`, err ?? "");
  },
  /** Лог + уведомление в Telegram */
  notify(msg: string): void {
    console.log(`[${ts()}] TG    ${msg.replace(/\n/g, " | ")}`);
    try {
      notifier?.(msg);
    } catch (e) {
      console.error(`[${ts()}] ERROR Не удалось отправить уведомление в Telegram`, e);
    }
  },
};
