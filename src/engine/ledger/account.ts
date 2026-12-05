import { assertInt, assertNonNegInt, notional, type Cents, type MilliShares, type PriceCents } from "../core/money";
import type { Fill, JournalEntry, JournalKind } from "../domain/types";

/**
 * A mutation the ledger refused: an overdraft, a short sale, a duplicate fill or an invalid entry. The account
 * is left unchanged.
 */
export class LedgerError extends Error {
  constructor(
    readonly code: "OVERDRAFT" | "SHORT" | "DUPLICATE_FILL" | "INVALID",
    message: string,
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

/**
 * Single-writer client account. All mutations are journaled before they are
 * applied, and every mutation validates *before* touching state, so a thrown
 * LedgerError leaves the account exactly as it was (atomicity).
 */
export class Account {
  private _cash: Cents = 0;
  private readonly _positions = new Map<string, MilliShares>();
  private readonly _journal: JournalEntry[] = [];
  private readonly fillIds = new Set<string>();
  private readonly orderIds = new Set<string>();
  private seq = 0;

  constructor(readonly clientId: string) {}

  get cash(): Cents {
    return this._cash;
  }

  qty(assetId: string): MilliShares {
    return this._positions.get(assetId) ?? 0;
  }

  positions(): ReadonlyMap<string, MilliShares> {
    return this._positions;
  }

  journal(): readonly JournalEntry[] {
    return this._journal;
  }

  private record(day: number, kind: JournalKind, cashDelta: Cents, extra: Partial<JournalEntry> = {}): void {
    this._journal.push({ seq: ++this.seq, day, kind, cashDelta, ...extra });
  }

  credit(day: number, amount: Cents, kind: "DEPOSIT" | "CONTRIBUTION" | "INTEREST"): void {
    assertNonNegInt(amount, "credit amount");
    if (amount === 0) return;
    this.record(day, kind, amount);
    this._cash += amount;
  }

  debit(day: number, amount: Cents, ref?: string): void {
    assertNonNegInt(amount, "debit amount");
    if (amount > this._cash) throw new LedgerError("OVERDRAFT", `${this.clientId}: withdrawal ${amount} > cash ${this._cash}`);
    if (amount === 0) return;
    this.record(day, "WITHDRAWAL", -amount, ref ? { ref } : {});
    this._cash -= amount;
  }

  applyFill(fill: Fill): void {
    if (fill.clientId !== this.clientId) throw new LedgerError("INVALID", `fill for ${fill.clientId} booked to ${this.clientId}`);
    if (this.fillIds.has(fill.fillId) || this.orderIds.has(fill.orderId)) {
      throw new LedgerError("DUPLICATE_FILL", `${this.clientId}: duplicate fill ${fill.fillId}/${fill.orderId}`);
    }
    assertInt(fill.qty, "fill qty");
    if (fill.qty <= 0) throw new LedgerError("INVALID", "fill qty must be > 0");
    assertNonNegInt(fill.grossCents, "gross");
    assertNonNegInt(fill.commissionCents, "commission");
    const held = this.qty(fill.assetId);
    let cashDelta: Cents;
    let qtyDelta: MilliShares;
    if (fill.side === "BUY") {
      cashDelta = -(fill.grossCents + fill.commissionCents);
      qtyDelta = fill.qty;
      if (this._cash + cashDelta < 0) throw new LedgerError("OVERDRAFT", `${this.clientId}: buy needs ${-cashDelta}, cash ${this._cash}`);
    } else {
      cashDelta = fill.grossCents - fill.commissionCents;
      qtyDelta = -fill.qty;
      if (fill.qty > held) throw new LedgerError("SHORT", `${this.clientId}: sell ${fill.qty} > held ${held} of ${fill.assetId}`);
    }
    // Validated; now apply.
    const gross = fill.side === "BUY" ? -fill.grossCents : fill.grossCents;
    this.record(fill.day, fill.side, gross, { assetId: fill.assetId, qtyDelta, ref: fill.orderId });
    if (fill.commissionCents > 0) this.record(fill.day, "COMMISSION", -fill.commissionCents, { ref: fill.orderId });
    this._cash += cashDelta;
    const next = held + qtyDelta;
    if (next === 0) this._positions.delete(fill.assetId);
    else this._positions.set(fill.assetId, next);
    this.fillIds.add(fill.fillId);
    this.orderIds.add(fill.orderId);
  }

  marketValue(prices: ReadonlyMap<string, PriceCents> | ((id: string) => PriceCents)): Cents {
    const px = typeof prices === "function" ? prices : (id: string) => prices.get(id) ?? 0;
    let v = 0;
    for (const [id, q] of this._positions) v += notional(q, px(id), "floor");
    return v;
  }

  nav(prices: ReadonlyMap<string, PriceCents> | ((id: string) => PriceCents)): Cents {
    return this._cash + this.marketValue(prices);
  }
}

/**
 * Independent recomputation of an account from its journal (used by the
 * Auditor). It keeps its place, so each audit replays only the new entries.
 */
export class JournalReplay {
  cash: Cents = 0;
  readonly positions = new Map<string, MilliShares>();
  private lastSeq = 0;
  private cursor = 0;

  advance(journal: readonly JournalEntry[]): this {
    for (; this.cursor < journal.length; this.cursor++) {
      const e = journal[this.cursor]!;
      if (e.seq <= this.lastSeq) throw new LedgerError("INVALID", `journal sequence not strictly increasing at ${e.seq}`);
      this.lastSeq = e.seq;
      this.cash += e.cashDelta;
      if (e.assetId && e.qtyDelta) {
        const q = (this.positions.get(e.assetId) ?? 0) + e.qtyDelta;
        if (q === 0) this.positions.delete(e.assetId);
        else this.positions.set(e.assetId, q);
      }
    }
    return this;
  }
}

/** Rebuild cash and positions from a journal in one pass. Convenience wrapper over JournalReplay. */
export function replayJournal(journal: readonly JournalEntry[]): { cash: Cents; positions: Map<string, MilliShares> } {
  return new JournalReplay().advance(journal);
}
