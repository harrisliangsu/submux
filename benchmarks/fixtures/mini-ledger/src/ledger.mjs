// In-memory account ledger with async external risk check.

export class AccountLedger {
  constructor(initialBalances = {}) {
    this.balances = new Map(Object.entries(initialBalances));
    this.transactions = [];
  }

  getBalance(accountId) {
    return this.balances.get(accountId) ?? 0;
  }

  async transfer({ id, fromAccount, toAccount, amount, checkRisk, notifyCredit }) {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error("Invalid transfer amount");
    }
    if (fromAccount === toAccount) {
      throw new Error("Self transfer not allowed");
    }

    const fromBalance = this.getBalance(fromAccount);
    if (fromBalance < amount) {
      throw new Error("Insufficient funds");
    }

    if (checkRisk) {
      const ok = await checkRisk({ id, fromAccount, toAccount, amount });
      if (!ok) {
        throw new Error("Transfer blocked by risk policy");
      }
    }

    this.balances.set(fromAccount, this.getBalance(fromAccount) - amount);

    if (notifyCredit) {
      await notifyCredit({ id, toAccount, amount });
    }

    this.balances.set(toAccount, this.getBalance(toAccount) + amount);
    const record = { id, fromAccount, toAccount, amount, createdAt: Date.now() };
    this.transactions.push(record);
    return record;
  }
}
