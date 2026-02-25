const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, 'stars_bot.db');

let db = null;
let _initPromise = null;

// ═══════════════════════════════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════════════════════════════

async function initDb() {
  if (db) return db;
  if (_initPromise) return _initPromise;
  _initPromise = (async () => {
    const SQL = await initSqlJs();
    if (fs.existsSync(DB_PATH)) {
      db = new SQL.Database(fs.readFileSync(DB_PATH));
    } else {
      db = new SQL.Database();
    }
    db.run('PRAGMA foreign_keys = ON');
    createTables();
    return db;
  })();
  return _initPromise;
}

function getDb() {
  if (!db) throw new Error('DB not initialized — call await initDb() first');
  return db;
}

function persist() {
  if (!db) return;
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
}

// ═══════════════════════════════════════════════════════════════════════════════
//  SCHEMA
// ═══════════════════════════════════════════════════════════════════════════════

function createTables() {
  const d = getDb();

  // Users — balance is internal game credits (1 Star = 1 credit)
  d.run(`
    CREATE TABLE IF NOT EXISTS users (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id      INTEGER NOT NULL UNIQUE,
      username         TEXT,
      first_name       TEXT,
      last_name        TEXT,
      balance          INTEGER NOT NULL DEFAULT 0,
      total_deposited  INTEGER NOT NULL DEFAULT 0,
      total_wagered    INTEGER NOT NULL DEFAULT 0,
      total_won        INTEGER NOT NULL DEFAULT 0,
      created_at       TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // Payments — each Telegram Stars payment, UNIQUE charge_id for idempotency
  d.run(`
    CREATE TABLE IF NOT EXISTS payments (
      id                          INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_payment_charge_id  TEXT NOT NULL UNIQUE,
      provider_payment_charge_id  TEXT,
      telegram_id                 INTEGER NOT NULL,
      stars_amount                INTEGER NOT NULL,
      credits_granted             INTEGER NOT NULL,
      currency                    TEXT NOT NULL DEFAULT 'XTR',
      payload                     TEXT,
      status                      TEXT NOT NULL DEFAULT 'completed',
      created_at                  TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (telegram_id) REFERENCES users(telegram_id)
    )
  `);

  // Bets — every game bet placed by a user
  d.run(`
    CREATE TABLE IF NOT EXISTS bets (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id INTEGER NOT NULL,
      game        TEXT NOT NULL,
      bet_amount  INTEGER NOT NULL,
      multiplier  REAL,
      win_amount  INTEGER NOT NULL DEFAULT 0,
      result      TEXT NOT NULL DEFAULT 'pending',
      details     TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (telegram_id) REFERENCES users(telegram_id)
    )
  `);

  // Transactions log — every balance change (deposit, bet, win, refund)
  d.run(`
    CREATE TABLE IF NOT EXISTS transactions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_id INTEGER NOT NULL,
      type        TEXT NOT NULL,
      amount      INTEGER NOT NULL,
      balance_before INTEGER NOT NULL,
      balance_after  INTEGER NOT NULL,
      ref_id      TEXT,
      description TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (telegram_id) REFERENCES users(telegram_id)
    )
  `);

  d.run('CREATE INDEX IF NOT EXISTS idx_pay_tgid ON payments(telegram_id)');
  d.run('CREATE INDEX IF NOT EXISTS idx_pay_charge ON payments(telegram_payment_charge_id)');
  d.run('CREATE INDEX IF NOT EXISTS idx_bets_tgid ON bets(telegram_id)');
  d.run('CREATE INDEX IF NOT EXISTS idx_tx_tgid ON transactions(telegram_id)');

  persist();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  QUERY HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

function queryOne(sql, params = []) {
  const stmt = getDb().prepare(sql);
  stmt.bind(params);
  if (stmt.step()) {
    const cols = stmt.getColumnNames();
    const vals = stmt.get();
    stmt.free();
    const row = {};
    cols.forEach((c, i) => { row[c] = vals[i]; });
    return row;
  }
  stmt.free();
  return null;
}

function queryAll(sql, params = []) {
  const stmt = getDb().prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    const cols = stmt.getColumnNames();
    const vals = stmt.get();
    const row = {};
    cols.forEach((c, i) => { row[c] = vals[i]; });
    rows.push(row);
  }
  stmt.free();
  return rows;
}

// ═══════════════════════════════════════════════════════════════════════════════
//  USERS
// ═══════════════════════════════════════════════════════════════════════════════

function upsertUser(telegramId, username, firstName, lastName) {
  getDb().run(
    `INSERT INTO users (telegram_id, username, first_name, last_name)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(telegram_id) DO UPDATE SET
       username   = excluded.username,
       first_name = excluded.first_name,
       last_name  = excluded.last_name,
       updated_at = datetime('now')`,
    [telegramId, username || null, firstName || null, lastName || null]
  );
  persist();
}

function getUser(telegramId) {
  return queryOne('SELECT * FROM users WHERE telegram_id = ?', [telegramId]);
}

function getBalance(telegramId) {
  const u = getUser(telegramId);
  return u ? u.balance : 0;
}

function hasEverDeposited(telegramId) {
  const u = getUser(telegramId);
  return u ? u.total_deposited > 0 : false;
}

// ═══════════════════════════════════════════════════════════════════════════════
//  PAYMENTS (Telegram Stars → Credits)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Record a Telegram Stars payment and credit user balance.
 * Idempotent: duplicate telegram_payment_charge_id → { ok: false, reason: 'duplicate' }
 * @param {Object} opts
 * @param {string} opts.chargeId - telegram_payment_charge_id (UNIQUE)
 * @param {string} opts.providerChargeId
 * @param {number} opts.telegramId
 * @param {number} opts.starsAmount - Stars paid
 * @param {number} opts.creditsToGrant - Credits to add to balance (1 Star = 1 credit by default)
 * @param {string} opts.currency
 * @param {string} opts.payload - JSON invoice payload
 */
function recordPayment({ chargeId, providerChargeId, telegramId, starsAmount, creditsToGrant, currency, payload }) {
  const d = getDb();

  // Idempotency: check if charge_id already exists
  const existing = queryOne(
    'SELECT id FROM payments WHERE telegram_payment_charge_id = ?', [chargeId]
  );
  if (existing) {
    return { ok: false, reason: 'duplicate' };
  }

  const user = getUser(telegramId);
  const balanceBefore = user ? user.balance : 0;
  const balanceAfter = balanceBefore + creditsToGrant;

  d.run('BEGIN TRANSACTION');
  try {
    // Insert payment record
    d.run(
      `INSERT INTO payments (telegram_payment_charge_id, provider_payment_charge_id, telegram_id, stars_amount, credits_granted, currency, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [chargeId, providerChargeId || null, telegramId, starsAmount, creditsToGrant, currency || 'XTR', payload || null]
    );

    // Credit user balance
    d.run(
      `UPDATE users SET balance = balance + ?, total_deposited = total_deposited + ?, updated_at = datetime('now')
       WHERE telegram_id = ?`,
      [creditsToGrant, creditsToGrant, telegramId]
    );

    // Log transaction
    d.run(
      `INSERT INTO transactions (telegram_id, type, amount, balance_before, balance_after, ref_id, description)
       VALUES (?, 'deposit', ?, ?, ?, ?, ?)`,
      [telegramId, creditsToGrant, balanceBefore, balanceAfter, chargeId,
       `Deposit: ${starsAmount} Stars → ${creditsToGrant} credits`]
    );

    d.run('COMMIT');
    persist();
    return { ok: true, balanceBefore, balanceAfter, creditsGranted: creditsToGrant };
  } catch (err) {
    try { d.run('ROLLBACK'); } catch (_) {}
    throw err;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  BETTING
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Check if user can place a bet. Returns { canBet, reason }.
 */
function canPlaceBet(telegramId, betAmount) {
  const user = getUser(telegramId);
  if (!user) return { canBet: false, reason: 'User not found. Send /start first.' };
  if (user.total_deposited === 0) return { canBet: false, reason: 'You must buy credits before playing. Use /buy.' };
  if (betAmount <= 0) return { canBet: false, reason: 'Bet amount must be positive.' };
  if (user.balance < betAmount) return { canBet: false, reason: `Insufficient balance. You have ${user.balance} credits, need ${betAmount}.` };
  return { canBet: true, balance: user.balance };
}

/**
 * Place a bet: deduct from balance, create bet record, log transaction.
 * Returns the bet record with id.
 */
function placeBet(telegramId, game, betAmount) {
  const d = getDb();
  const user = getUser(telegramId);
  if (!user || user.balance < betAmount) {
    throw new Error('Insufficient balance');
  }

  const balanceBefore = user.balance;
  const balanceAfter = balanceBefore - betAmount;

  d.run('BEGIN TRANSACTION');
  try {
    // Deduct balance
    d.run(
      `UPDATE users SET balance = balance - ?, total_wagered = total_wagered + ?, updated_at = datetime('now')
       WHERE telegram_id = ? AND balance >= ?`,
      [betAmount, betAmount, telegramId, betAmount]
    );

    // Create bet record
    d.run(
      `INSERT INTO bets (telegram_id, game, bet_amount, result) VALUES (?, ?, ?, 'pending')`,
      [telegramId, game, betAmount]
    );
    const bet = queryOne('SELECT last_insert_rowid() as id');
    const betId = bet.id;

    // Log transaction
    d.run(
      `INSERT INTO transactions (telegram_id, type, amount, balance_before, balance_after, ref_id, description)
       VALUES (?, 'bet', ?, ?, ?, ?, ?)`,
      [telegramId, -betAmount, balanceBefore, balanceAfter, `bet_${betId}`,
       `Bet: ${betAmount} credits on ${game}`]
    );

    d.run('COMMIT');
    persist();
    return { betId, balanceBefore, balanceAfter };
  } catch (err) {
    try { d.run('ROLLBACK'); } catch (_) {}
    throw err;
  }
}

/**
 * Resolve a bet: update result, credit winnings if any, log transaction.
 */
function resolveBet(betId, result, multiplier, winAmount) {
  const d = getDb();
  const betRow = queryOne('SELECT * FROM bets WHERE id = ?', [betId]);
  if (!betRow) throw new Error('Bet not found');
  if (betRow.result !== 'pending') throw new Error('Bet already resolved');

  const user = getUser(betRow.telegram_id);
  const balanceBefore = user.balance;
  const balanceAfter = balanceBefore + winAmount;

  d.run('BEGIN TRANSACTION');
  try {
    // Update bet record
    d.run(
      `UPDATE bets SET result = ?, multiplier = ?, win_amount = ? WHERE id = ?`,
      [result, multiplier, winAmount, betId]
    );

    // Credit winnings (if any)
    if (winAmount > 0) {
      d.run(
        `UPDATE users SET balance = balance + ?, total_won = total_won + ?, updated_at = datetime('now')
         WHERE telegram_id = ?`,
        [winAmount, winAmount, betRow.telegram_id]
      );
    }

    // Log transaction
    d.run(
      `INSERT INTO transactions (telegram_id, type, amount, balance_before, balance_after, ref_id, description)
       VALUES (?, 'win', ?, ?, ?, ?, ?)`,
      [betRow.telegram_id, winAmount, balanceBefore, balanceAfter, `bet_${betId}`,
       `${result === 'win' ? 'Win' : 'Loss'}: ${betRow.bet_amount} x${multiplier} = ${winAmount} credits (${betRow.game})`]
    );

    d.run('COMMIT');
    persist();
    return { balanceBefore, balanceAfter, winAmount };
  } catch (err) {
    try { d.run('ROLLBACK'); } catch (_) {}
    throw err;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  HISTORY & STATS
// ═══════════════════════════════════════════════════════════════════════════════

function getUserPayments(telegramId, limit = 10) {
  return queryAll(
    'SELECT * FROM payments WHERE telegram_id = ? ORDER BY created_at DESC LIMIT ?',
    [telegramId, limit]
  );
}

function getUserBets(telegramId, limit = 10) {
  return queryAll(
    'SELECT * FROM bets WHERE telegram_id = ? ORDER BY created_at DESC LIMIT ?',
    [telegramId, limit]
  );
}

function getUserTransactions(telegramId, limit = 20) {
  return queryAll(
    'SELECT * FROM transactions WHERE telegram_id = ? ORDER BY created_at DESC LIMIT ?',
    [telegramId, limit]
  );
}

function getStats() {
  return {
    users:       queryOne('SELECT COUNT(*) as c FROM users').c,
    depositors:  queryOne('SELECT COUNT(*) as c FROM users WHERE total_deposited > 0').c,
    payments:    queryOne('SELECT COUNT(*) as c FROM payments').c,
    totalStars:  queryOne('SELECT COALESCE(SUM(stars_amount),0) as s FROM payments').s,
    totalBets:   queryOne('SELECT COUNT(*) as c FROM bets').c,
    totalWagered: queryOne('SELECT COALESCE(SUM(bet_amount),0) as s FROM bets').s,
    totalWon:    queryOne('SELECT COALESCE(SUM(win_amount),0) as s FROM bets').s,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//  CLEANUP
// ═══════════════════════════════════════════════════════════════════════════════

function closeDb() {
  if (db) { persist(); db.close(); db = null; _initPromise = null; }
}

module.exports = {
  initDb, getDb, persist,
  upsertUser, getUser, getBalance, hasEverDeposited,
  recordPayment, getUserPayments,
  canPlaceBet, placeBet, resolveBet, getUserBets,
  getUserTransactions, getStats,
  closeDb,
};
