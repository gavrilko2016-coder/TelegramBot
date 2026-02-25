require('dotenv').config();

const express = require('express');
const TelegramBot = require('node-telegram-bot-api');
const db = require('./database');

// ═══════════════════════════════════════════════════════════════════════════════
//  CONFIG
// ═══════════════════════════════════════════════════════════════════════════════

const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) { console.error('❌ BOT_TOKEN not set in .env'); process.exit(1); }

const ADMIN_ID       = process.env.ADMIN_ID ? Number(process.env.ADMIN_ID) : null;
const PORT           = Number(process.env.PORT) || 3001;
const WEBHOOK_URL    = process.env.WEBHOOK_URL || '';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'stars-webhook-secret';

// Credit packages: Stars → game credits (1 Star = 1 credit)
const CREDIT_PACKAGES = [
  { id: 'credits_50',   stars: 50,   credits: 50,   label: '50 Credits',   desc: '50 game credits' },
  { id: 'credits_150',  stars: 150,  credits: 150,  label: '150 Credits',  desc: '150 game credits' },
  { id: 'credits_500',  stars: 500,  credits: 500,  label: '500 Credits',  desc: '500 game credits + 10% bonus' },
  { id: 'credits_1000', stars: 1000, credits: 1100, label: '1100 Credits', desc: '1000 Stars + 100 bonus credits' },
  { id: 'credits_5000', stars: 5000, credits: 6000, label: '6000 Credits', desc: '5000 Stars + 1000 bonus credits' },
];

// Available games
const GAMES = {
  coinflip: { name: 'Coin Flip',  minBet: 1, maxBet: 10000, emoji: '🪙' },
  dice:     { name: 'Dice Roll',  minBet: 1, maxBet: 5000,  emoji: '🎲' },
  slots:    { name: 'Slots',      minBet: 5, maxBet: 2000,  emoji: '🎰' },
};

// ═══════════════════════════════════════════════════════════════════════════════
//  BOT INIT
// ═══════════════════════════════════════════════════════════════════════════════

const bot = new TelegramBot(BOT_TOKEN, { polling: !WEBHOOK_URL });

// ═══════════════════════════════════════════════════════════════════════════════
//  LOGGING
// ═══════════════════════════════════════════════════════════════════════════════

function log(emoji, msg, data = {}) {
  const ts = new Date().toISOString();
  const extra = Object.keys(data).length ? ' ' + JSON.stringify(data) : '';
  console.log(`[${ts}] ${emoji} ${msg}${extra}`);
}

// ═══════════════════════════════════════════════════════════════════════════════
//  /start — Welcome + buttons
// ═══════════════════════════════════════════════════════════════════════════════

bot.onText(/\/start(.*)/, (msg, match) => {
  const { id, username, first_name, last_name } = msg.from;
  db.upsertUser(id, username, first_name, last_name);

  const deepLink = (match[1] || '').trim();

  // Deep link from app: /start buy → show packages immediately
  if (deepLink === 'buy') {
    log('🔗', 'Deep link: buy', { userId: id });
    sendPackageSelection(id);
    return;
  }

  const balance = db.getBalance(id);

  bot.sendMessage(id,
    `🎰 *Welcome to CryptoBet, ${first_name || 'Player'}!*\n\n` +
    `Buy credits with Telegram Stars and play games!\n` +
    `1 Star = 1 Credit (+ bonuses on large packs)\n\n` +
    `💰 Your balance: *${balance} credits*\n\n` +
    `*Commands:*\n` +
    `/buy — Buy credits\n` +
    `/balance — Check balance\n` +
    `/games — Play games\n` +
    `/history — Transaction history\n` +
    `/help — All commands`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: '💳 Buy Credits', callback_data: 'show_packages' }],
          [{ text: '🎮 Play Games', callback_data: 'show_games' }],
          [{ text: '💰 My Balance', callback_data: 'check_balance' }],
        ],
      },
    }
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
//  /help
// ═══════════════════════════════════════════════════════════════════════════════

bot.onText(/\/help/, (msg) => {
  bot.sendMessage(msg.chat.id,
    `*CryptoBet — Commands*\n\n` +
    `/start — Main menu\n` +
    `/buy — Buy credits with Telegram Stars\n` +
    `/balance — Check your credit balance\n` +
    `/games — List available games\n` +
    `/bet <game> <amount> — Place a bet\n` +
    `  Example: /bet coinflip 100\n` +
    `  Games: coinflip, dice, slots\n` +
    `/history — Transaction history\n` +
    `/mybets — Recent bets\n` +
    `/stats — Bot statistics (admin)\n\n` +
    `*How it works:*\n` +
    `1. Buy credits with /buy (pay with Telegram Stars)\n` +
    `2. Place bets with /bet\n` +
    `3. Win credits and keep playing!`,
    { parse_mode: 'Markdown' }
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
//  /buy — Show credit packages
// ═══════════════════════════════════════════════════════════════════════════════

bot.onText(/\/buy/, (msg) => {
  sendPackageSelection(msg.chat.id);
});

function sendPackageSelection(chatId) {
  const buttons = CREDIT_PACKAGES.map(pkg => [{
    text: `${pkg.label} — ${pkg.stars} ⭐`,
    callback_data: `buy_${pkg.id}`,
  }]);

  bot.sendMessage(chatId,
    '💳 *Buy Credits*\n\n' +
    'Pay with Telegram Stars. Credits added instantly!\n\n' +
    CREDIT_PACKAGES.map(p =>
      `⭐ *${p.label}* — ${p.stars} Stars` + (p.credits > p.stars ? ` (bonus +${p.credits - p.stars})` : '')
    ).join('\n'),
    { parse_mode: 'Markdown', reply_markup: { inline_keyboard: buttons } }
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//  /balance
// ═══════════════════════════════════════════════════════════════════════════════

bot.onText(/\/balance/, (msg) => {
  sendBalance(msg.chat.id, msg.from.id);
});

function sendBalance(chatId, userId) {
  const user = db.getUser(userId);
  if (!user) {
    bot.sendMessage(chatId, '❌ User not found. Send /start first.');
    return;
  }

  bot.sendMessage(chatId,
    `💰 *Your Balance*\n\n` +
    `🎮 Credits: *${user.balance}*\n` +
    `📥 Total deposited: ${user.total_deposited}\n` +
    `🎲 Total wagered: ${user.total_wagered}\n` +
    `🏆 Total won: ${user.total_won}\n` +
    `📅 Member since: ${user.created_at}`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: '💳 Buy More Credits', callback_data: 'show_packages' }],
          [{ text: '🎮 Play Games', callback_data: 'show_games' }],
        ],
      },
    }
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//  /games — List available games
// ═══════════════════════════════════════════════════════════════════════════════

bot.onText(/\/games/, (msg) => {
  sendGamesList(msg.chat.id);
});

function sendGamesList(chatId) {
  let text = '🎮 *Available Games*\n\n';
  for (const [key, game] of Object.entries(GAMES)) {
    text += `${game.emoji} *${game.name}* — /bet ${key} <amount>\n`;
    text += `   Min: ${game.minBet} | Max: ${game.maxBet} credits\n\n`;
  }
  text += 'Example: `/bet coinflip 100`';

  bot.sendMessage(chatId, text, { parse_mode: 'Markdown' });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  /bet <game> <amount> — Place a bet
// ═══════════════════════════════════════════════════════════════════════════════

bot.onText(/\/bet(?:\s+(\S+))?(?:\s+(\d+))?/, (msg, match) => {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const gameName = match[1];
  const betAmount = match[2] ? parseInt(match[2], 10) : 0;

  // Validate game name
  if (!gameName || !GAMES[gameName]) {
    bot.sendMessage(chatId,
      '❌ Usage: `/bet <game> <amount>`\n\n' +
      'Games: ' + Object.keys(GAMES).join(', ') + '\n' +
      'Example: `/bet coinflip 100`',
      { parse_mode: 'Markdown' }
    );
    return;
  }

  const game = GAMES[gameName];

  // Validate bet amount
  if (!betAmount || betAmount <= 0) {
    bot.sendMessage(chatId, `❌ Enter a valid bet amount. Min: ${game.minBet}, Max: ${game.maxBet}`);
    return;
  }

  if (betAmount < game.minBet || betAmount > game.maxBet) {
    bot.sendMessage(chatId, `❌ Bet must be between ${game.minBet} and ${game.maxBet} credits.`);
    return;
  }

  // Balance check middleware
  const check = db.canPlaceBet(userId, betAmount);
  if (!check.canBet) {
    bot.sendMessage(chatId, `❌ ${check.reason}`, {
      reply_markup: check.reason.includes('buy') ? {
        inline_keyboard: [[{ text: '💳 Buy Credits', callback_data: 'show_packages' }]],
      } : undefined,
    });
    return;
  }

  // Place bet (deducts balance)
  let betResult;
  try {
    betResult = db.placeBet(userId, gameName, betAmount);
  } catch (err) {
    log('❌', 'Failed to place bet', { userId, game: gameName, amount: betAmount, error: err.message });
    bot.sendMessage(chatId, '❌ Failed to place bet. Please try again.');
    return;
  }

  log('🎲', 'Bet placed', { userId, game: gameName, amount: betAmount, betId: betResult.betId });

  // Run game logic
  const { result, multiplier, winAmount, description } = runGame(gameName, betAmount);

  // Resolve bet (credits winnings)
  try {
    const resolved = db.resolveBet(betResult.betId, result, multiplier, winAmount);

    const resultEmoji = result === 'win' ? '🏆' : '💀';
    const newBalance = resolved.balanceAfter;

    bot.sendMessage(chatId,
      `${game.emoji} *${game.name}*\n\n` +
      `🎯 Bet: *${betAmount}* credits\n` +
      `${description}\n\n` +
      `${resultEmoji} *${result === 'win' ? 'WIN' : 'LOSS'}!*\n` +
      (winAmount > 0 ? `💰 Won: *${winAmount}* credits (x${multiplier})\n` : '') +
      `💰 Balance: *${newBalance}* credits`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: `🔄 Bet ${betAmount} again`, callback_data: `quickbet_${gameName}_${betAmount}` }],
            [{ text: '🎮 Other Games', callback_data: 'show_games' }],
          ],
        },
      }
    );

    log(result === 'win' ? '🏆' : '💀', `Bet resolved: ${result}`, {
      userId, game: gameName, bet: betAmount, multiplier, winAmount, newBalance,
    });

  } catch (err) {
    log('❌', 'Failed to resolve bet', { betId: betResult.betId, error: err.message });
    bot.sendMessage(chatId, '⚠️ Error resolving bet. Contact support.');
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
//  GAME LOGIC
// ═══════════════════════════════════════════════════════════════════════════════

function runGame(gameName, betAmount) {
  switch (gameName) {
    case 'coinflip': return gameCoinFlip(betAmount);
    case 'dice':     return gameDice(betAmount);
    case 'slots':    return gameSlots(betAmount);
    default:         return { result: 'loss', multiplier: 0, winAmount: 0, description: 'Unknown game' };
  }
}

// Coin Flip: 50/50, pays 1.95x
function gameCoinFlip(betAmount) {
  const side = Math.random() < 0.5 ? 'Heads' : 'Tails';
  const playerPick = Math.random() < 0.5 ? 'Heads' : 'Tails';
  const win = side === playerPick;
  const multiplier = 1.95;
  return {
    result: win ? 'win' : 'loss',
    multiplier: win ? multiplier : 0,
    winAmount: win ? Math.floor(betAmount * multiplier) : 0,
    description: `🪙 You picked: *${playerPick}*\n🪙 Result: *${side}*`,
  };
}

// Dice: roll 1-6, high (4-6) wins, pays based on number
function gameDice(betAmount) {
  const roll = Math.floor(Math.random() * 6) + 1;
  const diceEmojis = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
  let multiplier = 0;
  if (roll === 6) multiplier = 3.0;
  else if (roll === 5) multiplier = 2.0;
  else if (roll === 4) multiplier = 1.5;
  const win = multiplier > 0;
  return {
    result: win ? 'win' : 'loss',
    multiplier,
    winAmount: win ? Math.floor(betAmount * multiplier) : 0,
    description: `🎲 Roll: ${diceEmojis[roll - 1]} *${roll}*\n` +
      (win ? `✅ ${roll}+ pays x${multiplier}` : `❌ Need 4+ to win`),
  };
}

// Slots: 3 symbols, match = win
function gameSlots(betAmount) {
  const symbols = ['🍒', '🍋', '🍊', '🍇', '💎', '7️⃣'];
  const reel = () => symbols[Math.floor(Math.random() * symbols.length)];
  const r1 = reel(), r2 = reel(), r3 = reel();
  const line = `[ ${r1} | ${r2} | ${r3} ]`;

  let multiplier = 0;
  let label = '';
  if (r1 === r2 && r2 === r3) {
    if (r1 === '7️⃣') { multiplier = 50; label = '🔥 JACKPOT!'; }
    else if (r1 === '💎') { multiplier = 25; label = '💎 DIAMONDS!'; }
    else { multiplier = 10; label = '🎉 THREE OF A KIND!'; }
  } else if (r1 === r2 || r2 === r3 || r1 === r3) {
    multiplier = 2;
    label = '✅ Pair!';
  }

  const win = multiplier > 0;
  return {
    result: win ? 'win' : 'loss',
    multiplier,
    winAmount: win ? Math.floor(betAmount * multiplier) : 0,
    description: `🎰 ${line}\n${win ? label : '❌ No match'}`,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//  CALLBACK QUERIES
// ═══════════════════════════════════════════════════════════════════════════════

bot.on('callback_query', (query) => {
  const chatId = query.message.chat.id;
  const userId = query.from.id;
  const data = query.data;

  bot.answerCallbackQuery(query.id);

  if (data === 'show_packages') {
    sendPackageSelection(chatId);
    return;
  }

  if (data === 'show_games') {
    sendGamesList(chatId);
    return;
  }

  if (data === 'check_balance') {
    sendBalance(chatId, userId);
    return;
  }

  // buy_credits_50, buy_credits_150, etc.
  if (data.startsWith('buy_')) {
    const pkgId = data.replace('buy_', '');
    const pkg = CREDIT_PACKAGES.find(p => p.id === pkgId);
    if (!pkg) {
      bot.sendMessage(chatId, '❌ Package not found.');
      return;
    }
    sendStarsInvoice(chatId, userId, pkg);
    return;
  }

  // quickbet_coinflip_100
  if (data.startsWith('quickbet_')) {
    const parts = data.split('_');
    const gameName = parts[1];
    const amount = parseInt(parts[2], 10);
    if (gameName && amount > 0) {
      // Simulate /bet command by constructing a fake msg
      const fakeMsg = { chat: { id: chatId }, from: query.from };
      const fakeMatch = [null, gameName, String(amount)];
      handleBet(fakeMsg, fakeMatch);
    }
    return;
  }
});

// Extract bet handler for reuse from callback
function handleBet(msg, match) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const gameName = match[1];
  const betAmount = parseInt(match[2], 10);

  if (!gameName || !GAMES[gameName] || !betAmount) return;

  const game = GAMES[gameName];
  if (betAmount < game.minBet || betAmount > game.maxBet) {
    bot.sendMessage(chatId, `❌ Bet must be between ${game.minBet} and ${game.maxBet} credits.`);
    return;
  }

  const check = db.canPlaceBet(userId, betAmount);
  if (!check.canBet) {
    bot.sendMessage(chatId, `❌ ${check.reason}`, {
      reply_markup: check.reason.includes('buy') ? {
        inline_keyboard: [[{ text: '💳 Buy Credits', callback_data: 'show_packages' }]],
      } : undefined,
    });
    return;
  }

  let betResult;
  try {
    betResult = db.placeBet(userId, gameName, betAmount);
  } catch (err) {
    log('❌', 'Failed to place bet', { userId, game: gameName, amount: betAmount, error: err.message });
    bot.sendMessage(chatId, '❌ Failed to place bet. Please try again.');
    return;
  }

  const { result, multiplier, winAmount, description } = runGame(gameName, betAmount);

  try {
    const resolved = db.resolveBet(betResult.betId, result, multiplier, winAmount);
    const resultEmoji = result === 'win' ? '🏆' : '💀';

    bot.sendMessage(chatId,
      `${game.emoji} *${game.name}*\n\n` +
      `🎯 Bet: *${betAmount}* credits\n` +
      `${description}\n\n` +
      `${resultEmoji} *${result === 'win' ? 'WIN' : 'LOSS'}!*\n` +
      (winAmount > 0 ? `💰 Won: *${winAmount}* credits (x${multiplier})\n` : '') +
      `💰 Balance: *${resolved.balanceAfter}* credits`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: `🔄 Bet ${betAmount} again`, callback_data: `quickbet_${gameName}_${betAmount}` }],
            [{ text: '🎮 Other Games', callback_data: 'show_games' }],
          ],
        },
      }
    );

    log(result === 'win' ? '🏆' : '💀', 'Bet resolved', {
      userId, game: gameName, bet: betAmount, multiplier, winAmount, balance: resolved.balanceAfter,
    });
  } catch (err) {
    log('❌', 'Failed to resolve bet', { error: err.message });
    bot.sendMessage(chatId, '⚠️ Error resolving bet. Contact support.');
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  SEND TELEGRAM STARS INVOICE
// ═══════════════════════════════════════════════════════════════════════════════

function sendStarsInvoice(chatId, userId, pkg) {
  const payload = JSON.stringify({
    package_id: pkg.id,
    stars: pkg.stars,
    credits: pkg.credits,
    user_id: userId,
    ts: Date.now(),
  });

  log('📤', 'Sending invoice', { userId, package: pkg.id, stars: pkg.stars, credits: pkg.credits });

  bot.sendInvoice(
    chatId,
    pkg.label,                                   // title
    pkg.desc,                                    // description
    payload,                                     // invoice_payload
    '',                                          // provider_token (empty for Stars)
    'XTR',                                       // currency
    [{ label: pkg.label, amount: pkg.stars }]    // prices
  ).catch(err => {
    log('❌', 'Failed to send invoice', { error: err.message });
    bot.sendMessage(chatId, '❌ Failed to create invoice. Please try again.');
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  PRE-CHECKOUT QUERY — Validate BEFORE charging
// ═══════════════════════════════════════════════════════════════════════════════

bot.on('pre_checkout_query', (query) => {
  log('🔍', 'Pre-checkout query', {
    userId: query.from.id, amount: query.total_amount, currency: query.currency,
  });

  try {
    // 1. Parse payload
    let payload;
    try { payload = JSON.parse(query.invoice_payload); }
    catch {
      log('❌', 'Invalid payload', { raw: query.invoice_payload });
      bot.answerPreCheckoutQuery(query.id, false, { error_message: 'Invalid payment data.' });
      return;
    }

    // 2. Validate package exists
    const pkg = CREDIT_PACKAGES.find(p => p.id === payload.package_id);
    if (!pkg) {
      log('❌', 'Unknown package', { packageId: payload.package_id });
      bot.answerPreCheckoutQuery(query.id, false, { error_message: 'Unknown package.' });
      return;
    }

    // 3. Validate amount
    if (query.total_amount !== pkg.stars) {
      log('❌', 'Amount mismatch', { expected: pkg.stars, got: query.total_amount });
      bot.answerPreCheckoutQuery(query.id, false, { error_message: 'Price mismatch.' });
      return;
    }

    // 4. Validate currency
    if (query.currency !== 'XTR') {
      log('❌', 'Wrong currency', { got: query.currency });
      bot.answerPreCheckoutQuery(query.id, false, { error_message: 'Invalid currency.' });
      return;
    }

    // 5. Validate user_id matches sender
    if (payload.user_id !== query.from.id) {
      log('❌', 'User mismatch', { payload: payload.user_id, sender: query.from.id });
      bot.answerPreCheckoutQuery(query.id, false, { error_message: 'User verification failed.' });
      return;
    }

    // 6. Validate credits in payload match package
    if (payload.credits !== pkg.credits) {
      log('❌', 'Credits mismatch', { expected: pkg.credits, got: payload.credits });
      bot.answerPreCheckoutQuery(query.id, false, { error_message: 'Data integrity error.' });
      return;
    }

    // 7. Ensure user in DB
    db.upsertUser(query.from.id, query.from.username, query.from.first_name, query.from.last_name);

    // 8. APPROVE
    log('✅', 'Pre-checkout APPROVED', { userId: query.from.id, package: pkg.id });
    bot.answerPreCheckoutQuery(query.id, true);

  } catch (err) {
    log('❌', 'Pre-checkout error', { error: err.message });
    try { bot.answerPreCheckoutQuery(query.id, false, { error_message: 'Internal error.' }); } catch (_) {}
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
//  SUCCESSFUL PAYMENT — Credit balance
// ═══════════════════════════════════════════════════════════════════════════════

bot.on('message', (msg) => {
  if (!msg.successful_payment) return;

  const payment = msg.successful_payment;
  const userId = msg.from.id;
  const chatId = msg.chat.id;

  log('💰', 'Payment received', {
    userId, chargeId: payment.telegram_payment_charge_id,
    amount: payment.total_amount, currency: payment.currency,
  });

  try {
    // 1. Ensure user exists
    db.upsertUser(userId, msg.from.username, msg.from.first_name, msg.from.last_name);

    // 2. Parse payload for credits amount
    let payload = {};
    try { payload = JSON.parse(payment.invoice_payload); } catch {}

    const pkg = CREDIT_PACKAGES.find(p => p.id === payload.package_id);
    const creditsToGrant = pkg ? pkg.credits : payment.total_amount; // fallback: 1 star = 1 credit

    // 3. Record payment + credit balance (idempotent)
    const result = db.recordPayment({
      chargeId: payment.telegram_payment_charge_id,
      providerChargeId: payment.provider_payment_charge_id,
      telegramId: userId,
      starsAmount: payment.total_amount,
      creditsToGrant,
      currency: payment.currency,
      payload: payment.invoice_payload,
    });

    if (!result.ok && result.reason === 'duplicate') {
      log('⚠️', 'DUPLICATE payment blocked', { chargeId: payment.telegram_payment_charge_id });
      bot.sendMessage(chatId,
        '⚠️ This payment was already processed.\n' +
        'Your balance was NOT changed.\n' +
        'Use /balance to check your credits.'
      );
      return;
    }

    // 4. Notify user
    bot.sendMessage(chatId,
      `✅ *Payment Successful!*\n\n` +
      `⭐ Paid: *${payment.total_amount} Stars*\n` +
      `🎮 Credited: *+${creditsToGrant} credits*\n` +
      `💰 New balance: *${result.balanceAfter} credits*\n\n` +
      `Ready to play! Use /games to start! 🎰`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🎮 Play Now', callback_data: 'show_games' }],
            [{ text: '💰 My Balance', callback_data: 'check_balance' }],
          ],
        },
      }
    );

    log('✅', 'Payment processed', {
      userId, stars: payment.total_amount, credits: creditsToGrant,
      balanceBefore: result.balanceBefore, balanceAfter: result.balanceAfter,
    });

    // 5. Notify admin
    if (ADMIN_ID) {
      bot.sendMessage(ADMIN_ID,
        `💰 *New Payment!*\n\n` +
        `👤 ${msg.from.first_name || ''} (@${msg.from.username || 'N/A'}) [${userId}]\n` +
        `⭐ ${payment.total_amount} Stars → ${creditsToGrant} credits\n` +
        `💰 Balance: ${result.balanceBefore} → ${result.balanceAfter}\n` +
        `🆔 ${payment.telegram_payment_charge_id}`,
        { parse_mode: 'Markdown' }
      ).catch(() => {});
    }

  } catch (err) {
    log('❌', 'Payment processing error', { error: err.message, stack: err.stack });
    bot.sendMessage(chatId, '⚠️ Payment received but error crediting your account. Contact support.');
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
//  /history — Transaction log
// ═══════════════════════════════════════════════════════════════════════════════

bot.onText(/\/history/, (msg) => {
  const txs = db.getUserTransactions(msg.from.id, 15);

  if (txs.length === 0) {
    bot.sendMessage(msg.chat.id, '📭 No transactions yet. Use /buy to get credits!');
    return;
  }

  let text = '📜 *Transaction History*\n\n';
  for (const tx of txs) {
    const icon = tx.type === 'deposit' ? '📥' : tx.type === 'bet' ? '🎲' : tx.type === 'win' ? '🏆' : '📋';
    const sign = tx.amount >= 0 ? '+' : '';
    text += `${icon} ${sign}${tx.amount} | ${tx.balance_after} bal | ${tx.created_at.slice(5, 16)}\n`;
  }

  bot.sendMessage(msg.chat.id, text, { parse_mode: 'Markdown' });
});

// ═══════════════════════════════════════════════════════════════════════════════
//  /mybets — Recent bets
// ═══════════════════════════════════════════════════════════════════════════════

bot.onText(/\/mybets/, (msg) => {
  const bets = db.getUserBets(msg.from.id, 10);

  if (bets.length === 0) {
    bot.sendMessage(msg.chat.id, '📭 No bets yet. Use /games to start playing!');
    return;
  }

  let text = '🎲 *Recent Bets*\n\n';
  for (const b of bets) {
    const icon = b.result === 'win' ? '🏆' : b.result === 'loss' ? '💀' : '⏳';
    text += `${icon} ${b.game} | Bet: ${b.bet_amount} | Won: ${b.win_amount} | x${b.multiplier || 0}\n`;
  }

  bot.sendMessage(msg.chat.id, text, { parse_mode: 'Markdown' });
});

// ═══════════════════════════════════════════════════════════════════════════════
//  /stats — Admin only
// ═══════════════════════════════════════════════════════════════════════════════

bot.onText(/\/stats/, (msg) => {
  if (ADMIN_ID && msg.from.id !== ADMIN_ID) {
    bot.sendMessage(msg.chat.id, '❌ Admin only.');
    return;
  }

  const s = db.getStats();
  const houseEdge = s.totalWagered > 0 ? ((s.totalWagered - s.totalWon) / s.totalWagered * 100).toFixed(2) : '0.00';

  bot.sendMessage(msg.chat.id,
    `📊 *Bot Statistics*\n\n` +
    `👥 Users: ${s.users} (${s.depositors} depositors)\n` +
    `💳 Payments: ${s.payments}\n` +
    `⭐ Total Stars received: ${s.totalStars}\n` +
    `🎲 Total bets: ${s.totalBets}\n` +
    `💰 Total wagered: ${s.totalWagered} credits\n` +
    `🏆 Total won: ${s.totalWon} credits\n` +
    `🏦 House edge: ${houseEdge}%`,
    { parse_mode: 'Markdown' }
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
//  EXPRESS + WEBHOOK
// ═══════════════════════════════════════════════════════════════════════════════

const app = express();

// CORS — allow frontend app to call API
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type, X-Telegram-Init-Data');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

app.use(express.json());

// Health check
app.get('/', (req, res) => {
  const s = db.getStats();
  res.json({ status: 'ok', bot: 'telegram-stars-bot', uptime: process.uptime(), stats: s });
});

// ─── API: Get user balance & info ────────────────────────────────────────────
// GET /api/user/:telegramId
app.get('/api/user/:telegramId', (req, res) => {
  try {
    const telegramId = Number(req.params.telegramId);
    if (!telegramId) return res.status(400).json({ error: 'Invalid telegram_id' });

    const user = db.getUser(telegramId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    res.json({
      telegram_id: user.telegram_id,
      balance: user.balance,
      total_deposited: user.total_deposited,
      total_wagered: user.total_wagered,
      total_won: user.total_won,
      created_at: user.created_at,
    });
  } catch (err) {
    log('❌', 'API /user error', { error: err.message });
    res.status(500).json({ error: 'Internal error' });
  }
});

// ─── API: Place a bet from the app ───────────────────────────────────────────
// POST /api/bet  { telegram_id, game, amount }
app.post('/api/bet', (req, res) => {
  try {
    const { telegram_id, game, amount } = req.body;
    if (!telegram_id || !game || !amount) {
      return res.status(400).json({ error: 'Missing telegram_id, game, or amount' });
    }

    const check = db.canPlaceBet(telegram_id, amount);
    if (!check.canBet) {
      return res.status(400).json({ error: check.reason, canBet: false });
    }

    const betResult = db.placeBet(telegram_id, game, amount);
    log('🎲', 'API bet placed', { userId: telegram_id, game, amount, betId: betResult.betId });

    res.json({
      ok: true,
      bet_id: betResult.betId,
      balance_before: betResult.balanceBefore,
      balance_after: betResult.balanceAfter,
    });
  } catch (err) {
    log('❌', 'API /bet error', { error: err.message });
    res.status(500).json({ error: 'Internal error' });
  }
});

// ─── API: Resolve a bet from the app ─────────────────────────────────────────
// POST /api/bet/resolve  { bet_id, result, multiplier, win_amount }
app.post('/api/bet/resolve', (req, res) => {
  try {
    const { bet_id, result, multiplier, win_amount } = req.body;
    if (!bet_id || !result) {
      return res.status(400).json({ error: 'Missing bet_id or result' });
    }

    const resolved = db.resolveBet(bet_id, result, multiplier || 0, win_amount || 0);
    log('🏆', 'API bet resolved', { betId: bet_id, result, multiplier, win_amount });

    res.json({
      ok: true,
      balance_before: resolved.balanceBefore,
      balance_after: resolved.balanceAfter,
      win_amount: resolved.winAmount,
    });
  } catch (err) {
    log('❌', 'API /bet/resolve error', { error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// ─── API: Get user transactions ──────────────────────────────────────────────
// GET /api/user/:telegramId/transactions
app.get('/api/user/:telegramId/transactions', (req, res) => {
  try {
    const telegramId = Number(req.params.telegramId);
    const limit = Number(req.query.limit) || 20;
    const txs = db.getUserTransactions(telegramId, limit);
    res.json(txs);
  } catch (err) {
    res.status(500).json({ error: 'Internal error' });
  }
});

// ─── API: Register/update user (called on app load) ─────────────────────────
// POST /api/user/sync  { telegram_id, username, first_name, last_name }
app.post('/api/user/sync', (req, res) => {
  try {
    const { telegram_id, username, first_name, last_name } = req.body;
    if (!telegram_id) return res.status(400).json({ error: 'Missing telegram_id' });

    db.upsertUser(telegram_id, username, first_name, last_name);
    const user = db.getUser(telegram_id);

    res.json({
      telegram_id: user.telegram_id,
      balance: user.balance,
      total_deposited: user.total_deposited,
      total_wagered: user.total_wagered,
      total_won: user.total_won,
    });
  } catch (err) {
    log('❌', 'API /user/sync error', { error: err.message });
    res.status(500).json({ error: 'Internal error' });
  }
});

// Webhook endpoint
app.post(`/webhook/${WEBHOOK_SECRET}`, (req, res) => {
  bot.processUpdate(req.body);
  res.sendStatus(200);
});

// ═══════════════════════════════════════════════════════════════════════════════
//  LAUNCH
// ═══════════════════════════════════════════════════════════════════════════════

async function launch() {
  log('🤖', 'Starting Telegram Stars Bot...');

  await db.initDb();
  log('🗄️', 'Database initialized');

  app.listen(PORT, () => {
    log('🌐', `Express server on port ${PORT}`);
  });

  if (WEBHOOK_URL) {
    const hookUrl = `${WEBHOOK_URL}/webhook/${WEBHOOK_SECRET}`;
    await bot.setWebHook(hookUrl);
    log('🔗', `Webhook set: ${hookUrl}`);
  } else {
    log('📡', 'No WEBHOOK_URL — long polling mode (dev)');
  }

  const s = db.getStats();
  log('📊', `DB: ${s.users} users, ${s.payments} payments, ${s.totalStars} Stars, ${s.totalBets} bets`);
  log('✅', 'Bot is running!');
}

launch().catch(err => {
  log('❌', 'Failed to start', { error: err.message });
  process.exit(1);
});

// ═══════════════════════════════════════════════════════════════════════════════
//  GRACEFUL SHUTDOWN
// ═══════════════════════════════════════════════════════════════════════════════

function shutdown(signal) {
  log('🛑', `Shutting down (${signal})...`);
  db.closeDb();
  process.exit(0);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
