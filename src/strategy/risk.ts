import type { ContractDetail } from "mexc-futures-sdk";
import type { Settings } from "../config.js";
import type { TradeSignal } from "./signals.js";

export interface PositionSizing {
  /** Объём в контрактах (кратен volUnit) */
  vol: number;
  /** Плечо */
  leverage: number;
  /** Маржа в USDT */
  marginUsd: number;
  /** Нотионал позиции в USDT */
  notionalUsd: number;
  /** Сколько USDT будет потеряно при срабатывании стопа */
  riskUsd: number;
  /** Дистанция до стопа в % */
  stopDistPct: number;
}

export type SizingResult =
  | { ok: true; sizing: PositionSizing }
  | { ok: false; error: string };

/**
 * Расчёт объёма, плеча и маржи так, чтобы при срабатывании стопа
 * терялось ровно riskPct % от депозита (equity).
 *
 * Логика:
 *  1. riskUsd = equity * riskPct
 *  2. Потеря на 1 контракт при стопе = contractSize * |entry - stop|
 *  3. vol = riskUsd / потеря_на_контракт (округляем вниз до volUnit)
 *  4. Плечо подбираем минимально необходимое, чтобы маржа влезла в доступный
 *     баланс, но с проверкой, что цена ликвидации дальше стопа.
 */
export function calcPositionSizing(
  signal: TradeSignal,
  contract: ContractDetail,
  equity: number,
  available: number,
  settings: Settings,
): SizingResult {
  const entry = signal.entryPrice;
  const stopDist = Math.abs(entry - signal.stopPrice);
  const stopDistPct = (stopDist / entry) * 100;

  if (stopDist <= 0) return { ok: false, error: "Нулевая дистанция стопа" };
  if (equity <= 0) return { ok: false, error: "Нулевой депозит" };

  const riskUsd = equity * (settings.riskPct / 100);

  // Потеря на 1 контракт при срабатывании стопа
  const lossPerContract = contract.contractSize * stopDist;
  if (lossPerContract <= 0) return { ok: false, error: "Некорректный contractSize" };

  // Объём в контрактах, округляем вниз до volUnit
  const rawVol = riskUsd / lossPerContract;
  const volUnit = contract.volUnit > 0 ? contract.volUnit : 1;
  let vol = Math.floor(rawVol / volUnit) * volUnit;
  // volUnit может быть дробным — приводим к volScale
  vol = Number(vol.toFixed(contract.volScale ?? 0));

  if (vol < contract.minVol) {
    return {
      ok: false,
      error:
        `Объём ${vol} меньше минимального ${contract.minVol} контрактов ` +
        `(депозит слишком мал для riskPct=${settings.riskPct}% при стопе ${stopDistPct.toFixed(3)}%)`,
    };
  }
  if (contract.maxVol > 0 && vol > contract.maxVol) vol = contract.maxVol;

  const notionalUsd = vol * contract.contractSize * entry;

  // ---- Подбор плеча ----
  const maxLevCap = Math.min(settings.maxLeverage, contract.maxLeverage);
  const mmr = contract.maintenanceMarginRate > 0 ? contract.maintenanceMarginRate : 0.005;

  // Ограничение по ликвидации: для изолированной маржи цена ликвидации примерно
  // в (1/leverage - mmr) от входа. Стоп должен сработать раньше ликвидации
  // с запасом 30%: 1/leverage >= stopDistPct*1.3 + mmr
  const maxSafeLeverage = Math.floor(1 / ((stopDistPct / 100) * 1.3 + mmr));
  if (maxSafeLeverage < contract.minLeverage) {
    return { ok: false, error: `Стоп слишком далеко (${stopDistPct.toFixed(2)}%): ликвидация сработает раньше стопа даже на минимальном плече` };
  }

  // Бюджет маржи: не больше 90% доступного баланса
  const marginBudget = available * 0.9;
  if (marginBudget <= 0) return { ok: false, error: "Нет доступного баланса под маржу" };

  // Минимальное плечо, при котором маржа влезает в бюджет
  let leverage = Math.ceil(notionalUsd / marginBudget);
  leverage = Math.max(leverage, contract.minLeverage, 1);
  leverage = Math.min(leverage, maxLevCap, maxSafeLeverage);

  const marginUsd = notionalUsd / leverage;
  if (marginUsd > marginBudget) {
    return {
      ok: false,
      error:
        `Не хватает баланса: нужна маржа $${marginUsd.toFixed(2)} при плече ${leverage}x ` +
        `(доступно $${available.toFixed(2)}). Уменьши riskPct или пополни баланс.`,
    };
  }

  return {
    ok: true,
    sizing: { vol, leverage, marginUsd, notionalUsd, riskUsd, stopDistPct },
  };
}

/** Округление цены до priceUnit контракта */
export function roundPrice(price: number, contract: ContractDetail): number {
  const unit = contract.priceUnit > 0 ? contract.priceUnit : Math.pow(10, -contract.priceScale);
  const rounded = Math.round(price / unit) * unit;
  return Number(rounded.toFixed(contract.priceScale ?? 8));
}
