import type { Cents } from "../core/money";
import type { Fill } from "../domain/types";
import { Account } from "../ledger/account";
import type { World } from "../sim/world";

/** The only component allowed to mutate client cash and positions. */
export class Custodian {
  constructor(private readonly world: World) {}

  /** Open an account with its starting deposit. Throws if one is already open. */
  open(clientId: string, initialCash: Cents): void {
    if (this.world.accounts.has(clientId)) throw new Error(`account ${clientId} already open`);
    const acct = new Account(clientId);
    acct.credit(0, initialCash, "DEPOSIT");
    this.world.accounts.set(clientId, acct);
  }

  /** The client's account. Throws for an unknown client. */
  account(clientId: string): Account {
    const a = this.world.accounts.get(clientId);
    if (!a) throw new Error(`unknown account ${clientId}`);
    return a;
  }

  /** Pay a contribution or interest into the account. */
  credit(clientId: string, day: number, amount: Cents, kind: "CONTRIBUTION" | "INTEREST"): void {
    this.account(clientId).credit(day, amount, kind);
  }

  /** Pay a withdrawal out of the account. Throws LedgerError if cash is short. */
  debit(clientId: string, day: number, amount: Cents, ref: string): void {
    this.account(clientId).debit(day, amount, ref);
  }

  /** Settles a fill atomically; throws LedgerError on overdraft/short/duplicate. */
  settle(fill: Fill): void {
    this.account(fill.clientId).applyFill(fill);
  }
}
