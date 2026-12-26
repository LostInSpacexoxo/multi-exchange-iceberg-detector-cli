import { homedir } from "node:os";
import { join } from "node:path";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmdirSync,
  renameSync,
  existsSync,
  lstatSync,
} from "node:fs";
import { Decimal } from "decimal.js";
import {
  check,
  checkExchange,
  positive,
  type Exchange,
  InputError,
} from "./domain.js";
import { validId, type Target } from "./orders.js";

export const caps = Object.freeze({
  orderUsd: 100,
  hourUsd: 200,
  dayUsd: 500,
  openOrders: 3,
});
interface Entry extends Target {
  owner: string;
  usd: number;
  time: number;
  orderId?: string;
  closed: boolean;
}

function validate(entry: Entry) {
  checkExchange(entry.exchange);
  check(
    typeof entry.owner === "string" &&
      /^[a-f0-9]{64}$/.test(entry.owner) &&
      typeof entry.instrument === "string" &&
      /^[A-Za-z0-9@_/-]{1,40}$/.test(entry.instrument) &&
      Number.isSafeInteger(entry.time) &&
      entry.time > 0 &&
      entry.time <= Date.now() &&
      positive(entry.usd) &&
      entry.usd <= caps.orderUsd &&
      typeof entry.closed === "boolean" &&
      (validId(entry.orderId) ||
        (!entry.closed && entry.orderId === undefined)) &&
      (entry.exchange !== "hyperliquid" ||
        (entry.asset &&
          Number.isSafeInteger(entry.asset) &&
          entry.asset >= 10000 &&
          entry.asset < 100000)),
    "Invalid journal entry",
  );
}

async function transaction<T>(
  action: (entries: Entry[], save: () => void) => Promise<T>,
) {
  const dir = join(homedir(), ".iceberg-detector");
  const file = join(dir, "orders.json"),
    lock = join(dir, "lock");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir);
    check(
      stat.isDirectory() &&
        (process.platform === "win32" || (stat.mode & 0o077) === 0),
      "Journal directory must be private",
    );
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    throw new InputError("Journal locked or inaccessible");
  }
  try {
    const entries: Entry[] = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : [];
    check(Array.isArray(entries), "Invalid journal");
    entries.forEach(validate);
    const save = () => {
      const temp = join(lock, "pending");
      writeFileSync(temp, JSON.stringify(entries) + "\n", {
        mode: 0o600,
        flag: "wx",
        flush: true,
      });
      renameSync(temp, file);
    };
    return await action(entries, save);
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(
      "Journal or SDK failure. Verify order status before retrying.",
    );
  } finally {
    rmdirSync(lock);
  }
}
export function reserve(
  target: Target,
  owner: string,
  usd: number,
  send: () => Promise<string>,
) {
  return transaction(async (entries, save) => {
    const time = Date.now();
    check(positive(usd) && usd <= caps.orderUsd, "Order cap exceeded");
    check(
      entries.filter((e) => !e.closed).length < caps.openOrders,
      "Open order cap exceeded",
    );
    const spent = (hours: number) =>
      entries
        .filter((e) => time - e.time < hours * 3600000)
        .reduce((sum, e) => sum.plus(e.usd), new Decimal(usd));
    check(spent(1).lte(caps.hourUsd), "Hourly cap exceeded");
    check(spent(24).lte(caps.dayUsd), "Daily cap exceeded");
    const entry: Entry = { ...target, owner, usd, time, closed: false };
    validate(entry);
    entries.push(entry);
    // Reserve before signing. An ambiguous response must never release the slot.
    save();
    try {
      entry.orderId = await send();
      check(validId(entry.orderId), "Invalid order id");
      save();
      return entry.orderId;
    } catch {
      throw new InputError(
        "Order unconfirmed. Reservation retained. Check the exchange before retrying.",
      );
    }
  });
}
export function owned(
  exchange: Exchange,
  orderId: string,
  live?: { owner: string; send: (entry: Target) => Promise<boolean> },
) {
  return transaction(async (entries, save) => {
    const matches = entries.filter(
      (x) =>
        x.exchange === exchange &&
        x.orderId === orderId &&
        !x.closed &&
        (!live || x.owner === live.owner),
    );
    check(matches.length <= 1, "Ambiguous owned order ID");
    const entry = matches[0];
    check(entry, "No matching open owned order");
    if (live) {
      check(
        await live.send(entry),
        "Cancellation unconfirmed. Reservation retained.",
      );
      entry.closed = true;
      save();
    }
    return { exchange, orderId, instrument: entry.instrument, dryRun: !live };
  });
}
