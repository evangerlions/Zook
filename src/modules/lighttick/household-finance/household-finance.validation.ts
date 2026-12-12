import { ApplicationError } from "../../../shared/errors.ts";
import { LedgerDecimal } from "../investments/decimal.ts";
import { fail, text } from "../learning/native-learning.validation.ts";

export const Money = LedgerDecimal;

export function amount(value: unknown, allowZero = true): string {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,10})?$/.test(value))
    fail(422, "请输入有效的非负金额，最多保留 10 位小数。");
  const parsed = new Money(value);
  if (!allowZero && parsed.isZero()) fail(422, "金额须大于零。");
  return parsed.toFixed();
}

export function businessDate(value: unknown): string {
  if (typeof value !== "string" || !/^(?:19[0-9]{2}|20[0-9]{2}|21[0-9]{2})-[0-9]{2}-[0-9]{2}$/.test(value))
    fail(422, "请提供有效日期（年-月-日）。");
  const date = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    fail(422, "请提供有效日期（年-月-日）。");
  return value;
}

export function shanghaiDate(clock: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(clock);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)!.value;
  return [part("year"), part("month"), part("day")].join("-");
}

export function monthOf(value: unknown): string {
  if (typeof value !== "string" || !/^(?:19[0-9]{2}|20[0-9]{2}|21[0-9]{2})-(0[1-9]|1[0-2])$/.test(value))
    fail(422, "请提供有效月份（年-月）。");
  return value;
}

export function resourceId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,96}$/.test(value)) fail(422, "资源编号无效。");
  return value;
}

export function label(value: unknown): string {
  const result = text(value, 100, true).trim();
  if (!result || /[\x00-\x1f\x7f]/.test(result)) fail(422, "名称不能为空或包含控制字符。");
  return result;
}

export function choice<T extends string>(value: unknown, values: readonly T[]): T {
  if (!values.includes(value as T)) fail(422, "不支持此选项。");
  return value as T;
}

export const capacityError = () => new ApplicationError(413, "VALIDATION_ERROR", "家庭理财记录已达到本版容量。");
