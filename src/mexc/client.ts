import {
  MexcFuturesClient,
  type ContractDetail,
  type Position,
  type SubmitOrderRequest,
  type SubmitOrderResponse,
} from "mexc-futures-sdk";
import { log } from "../utils/logger.js";

/**
 * Обёртка над mexc-futures-sdk (неофициальные web-token эндпоинты).
 * Позволяет обновлять токен на лету (команда /token в Telegram) без перезапуска.
 */
export class MexcClient {
  private sdk: MexcFuturesClient;
  private contractCache = new Map<string, ContractDetail>();

  constructor(private token: string) {
    this.sdk = this.build(token);
  }

  private build(token: string): MexcFuturesClient {
    return new MexcFuturesClient({
      authToken: token,
      logLevel: "SILENT",
    });
  }

  /** Обновить web-токен на лету */
  setToken(token: string): void {
    this.token = token;
    this.sdk = this.build(token);
    log.info("MEXC web-токен обновлён");
  }

  /** Проверка, что токен рабочий: пробуем приватный эндпоинт */
  async verifyAuth(): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await this.sdk.getAccountAsset("USDT");
      if (res?.success) return { ok: true };
      return { ok: false, error: `code=${res?.code}` };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  }

  /** Баланс USDT: equity и доступный баланс */
  async getBalance(): Promise<{ equity: number; available: number }> {
    const res = await this.sdk.getAccountAsset("USDT");
    if (!res?.success) throw new Error(`getAccountAsset failed: code=${res?.code}`);
    return { equity: res.data.equity, available: res.data.availableBalance };
  }

  /** Детали контракта (contractSize, volUnit, maxLeverage и т.д.), кешируются */
  async getContract(symbol: string): Promise<ContractDetail> {
    const cached = this.contractCache.get(symbol);
    if (cached) return cached;
    const res = await this.sdk.getContractDetail(symbol);
    if (!res?.success || !res.data || Array.isArray(res.data)) {
      throw new Error(`Контракт ${symbol} не найден`);
    }
    this.contractCache.set(symbol, res.data);
    return res.data;
  }

  /** Проверить, что символ существует на бирже */
  async symbolExists(symbol: string): Promise<boolean> {
    try {
      await this.getContract(symbol);
      return true;
    } catch {
      return false;
    }
  }

  async getLastPrice(symbol: string): Promise<number> {
    const res = await this.sdk.getTicker(symbol);
    if (!res?.success) throw new Error(`getTicker(${symbol}) failed`);
    return res.data.lastPrice;
  }

  async getOpenPositions(symbol?: string): Promise<Position[]> {
    const res = await this.sdk.getOpenPositions(symbol);
    if (!res?.success) throw new Error(`getOpenPositions failed: code=${res?.code}`);
    return res.data ?? [];
  }

  async getPositionHistory(pageSize = 20): Promise<Position[]> {
    const res = await this.sdk.getPositionHistory({ page_num: 1, page_size: pageSize });
    if (!res?.success) throw new Error(`getPositionHistory failed: code=${res?.code}`);
    return res.data ?? [];
  }

  async submitOrder(params: SubmitOrderRequest): Promise<SubmitOrderResponse> {
    return this.sdk.submitOrder(params);
  }

  /** Закрыть позицию рыночным ордером */
  async closePosition(pos: Position): Promise<SubmitOrderResponse> {
    const price = await this.getLastPrice(pos.symbol);
    // positionType: 1 = long -> закрываем side 4 (close long); 2 = short -> side 2 (close short)
    const side = pos.positionType === 1 ? 4 : 2;
    return this.sdk.submitOrder({
      symbol: pos.symbol,
      price,
      vol: pos.holdVol,
      side,
      type: 5, // market
      openType: pos.openType,
      positionId: pos.positionId,
      reduceOnly: true,
    });
  }

  async cancelAllOrders(symbol?: string): Promise<void> {
    await this.sdk.cancelAllOrders(symbol ? { symbol } : undefined);
  }
}
