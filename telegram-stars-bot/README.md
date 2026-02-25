# Telegram Stars Game Bot

Telegram бот для внутрішніх ігор з оплатою через **Telegram Stars**.
Купуй кредити за Stars → грай в ігри → вигравай!

**Stack:** `node-telegram-bot-api` + `Express` + `Webhook` + `SQLite (sql.js)`

## Можливості

- ⭐ **Оплата через Telegram Stars** (валюта `XTR`, `provider_token = ''`)
- 🔗 **Express + Webhook** — продакшн-ready HTTP сервер
-  **8 рівнів валідації** в `pre_checkout_query` перед списанням
- ✅ **Автоматичне зарахування кредитів** після `successful_payment`
- 🗄️ **SQLite** — 4 таблиці: `users`, `payments`, `bets`, `transactions`
- 🛡️ **Захист від дублікатів** — `UNIQUE` на `telegram_payment_charge_id`
- 🎮 **3 гри** — Coin Flip, Dice, Slots з різними множниками
- 🎲 **Система ставок** — middleware перевірки балансу, логування кожної ставки
- 🚫 **Захист від гри без покупки** — `total_deposited === 0` блокує ставки
- 📊 **Повне логування** — кожна зміна балансу записується в `transactions`
- 📡 **Fallback** — long polling для локальної розробки

## Архітектура

```
┌─────────────────────────────────────────────────────────┐
│                    TELEGRAM SERVERS                       │
│  User → Bot Chat → Stars Payment UI → Payment Callback  │
└───────────────┬─────────────────────────────┬───────────┘
                │ POST /webhook/SECRET        │
                ▼                             │
┌───────────────────────────────┐             │
│         EXPRESS SERVER         │             │
│  port 3001                    │             │
│  ┌─────────────────────────┐  │             │
│  │  bot.processUpdate()    │  │             │
│  └──────────┬──────────────┘  │             │
└─────────────┼─────────────────┘             │
              ▼                               │
┌───────────────────────────────┐             │
│     node-telegram-bot-api      │             │
│                                │             │
│  /start → Welcome + buttons    │             │
│  /buy   → sendInvoice (XTR)   │─────────────┘
│  /bet   → canPlaceBet() check  │
│          → placeBet()          │
│          → runGame()           │
│          → resolveBet()        │
│                                │
│  pre_checkout_query → 8 checks │
│  successful_payment → credits  │
└──────────┬─────────────────────┘
           ▼
┌───────────────────────────────┐
│        SQLite (sql.js)         │
│                                │
│  users        — balance, stats │
│  payments     — UNIQUE charge  │
│  bets         — game history   │
│  transactions — full audit log │
└────────────────────────────────┘
```

## Потік оплати

```
Користувач натискає "💳 Buy Credits"
        │
        ▼
bot.sendInvoice(chatId, title, desc, payload, '', 'XTR', prices)
        │
        ▼
Telegram показує вікно оплати Stars
        │
        ▼
bot.on('pre_checkout_query') — 8 перевірок:
        │  1. JSON.parse(payload)
        │  2. package_id існує в CREDIT_PACKAGES
        │  3. total_amount === pkg.stars
        │  4. currency === 'XTR'
        │  5. payload.user_id === query.from.id
        │  6. payload.credits === pkg.credits
        │  7. upsertUser() в БД
        │  8. answerPreCheckoutQuery(true)
        ▼
Telegram списує Stars
        │
        ▼
bot.on('message') → successful_payment:
        │  1. upsertUser()
        │  2. recordPayment() — ідемпотентний запис
        │     └─ SELECT перевірка дублікату
        │     └─ BEGIN → INSERT payment + UPDATE balance → COMMIT
        │     └─ INSERT в transactions (audit log)
        │  3. Повідомлення користувачу + адміну
        ▼
Кредити зараховані ✅
```

## Потік ставки

```
/bet coinflip 100
        │
        ▼
canPlaceBet() — middleware:
        │  ✓ Користувач існує?
        │  ✓ Робив хоча б 1 депозит? (total_deposited > 0)
        │  ✓ Сума ставки > 0?
        │  ✓ Баланс >= ставка?
        ▼
placeBet() — транзакція:
        │  UPDATE users SET balance = balance - bet
        │  INSERT INTO bets (pending)
        │  INSERT INTO transactions (bet log)
        ▼
runGame() — логіка гри (coinflip/dice/slots)
        ▼
resolveBet() — транзакція:
        │  UPDATE bets SET result, multiplier, win_amount
        │  UPDATE users SET balance = balance + winAmount (якщо виграш)
        │  INSERT INTO transactions (win/loss log)
        ▼
Результат відправлений користувачу ✅
```

## Захист

| Загроза | Рішення |
|---------|---------|
| Повторний платіж | `telegram_payment_charge_id UNIQUE` + SELECT перед INSERT |
| Підміна payload | 8 перевірок в pre_checkout: package, amount, currency, user_id, credits |
| Гра без покупки | `canPlaceBet()` перевіряє `total_deposited > 0` |
| Ставка > балансу | `canPlaceBet()` перевіряє `balance >= betAmount` |
| Подвійне списання | Атомарні SQLite транзакції (BEGIN/COMMIT/ROLLBACK) |
| Аудит | Кожна зміна балансу → запис в таблицю `transactions` |

## Встановлення

```bash
cd telegram-stars-bot
npm install
```

## Налаштування

```bash
cp .env.example .env
```

```env
BOT_TOKEN=123456789:ABCdefGHIjklMNOpqrsTUVwxyz
ADMIN_ID=123456789
PORT=3001
WEBHOOK_URL=https://yourdomain.com
WEBHOOK_SECRET=stars-webhook-secret-7x9k
```

### BOT_TOKEN
1. [@BotFather](https://t.me/BotFather) → `/newbot`
2. Скопіюйте токен

### Платежі Stars
1. @BotFather → `/mybots` → ваш бот → `Payments`
2. Оберіть **Telegram Stars**
3. `provider_token` для Stars не потрібен (передається `''`)

### Webhook
Бот автоматично реєструє webhook:
```
POST https://yourdomain.com/webhook/YOUR_SECRET
```
Для локальної розробки залиште `WEBHOOK_URL=` порожнім → long polling.

## Запуск

```bash
npm run dev    # Development (long polling + auto-restart)
npm start      # Production (webhook)
```

## Команди

| Команда | Опис |
|---------|------|
| `/start` | Головне меню + кнопки |
| `/buy` | Купити кредити за Stars |
| `/balance` | Перевірити баланс |
| `/games` | Список ігор |
| `/bet <game> <amount>` | Зробити ставку |
| `/history` | Історія транзакцій |
| `/mybets` | Історія ставок |
| `/help` | Всі команди |
| `/stats` | Статистика (адмін) |

## Пакети кредитів

| Пакет | Stars | Кредити | Бонус |
|-------|-------|---------|-------|
| 50 Credits | 50 | 50 | — |
| 150 Credits | 150 | 150 | — |
| 500 Credits | 500 | 500 | — |
| 1100 Credits | 1000 | 1100 | +100 |
| 6000 Credits | 5000 | 6000 | +1000 |

## Ігри

| Гра | Команда | Множники | Мін/Макс |
|-----|---------|----------|----------|
| 🪙 Coin Flip | `/bet coinflip 100` | x1.95 (50/50) | 1–10000 |
| 🎲 Dice Roll | `/bet dice 100` | x1.5/x2.0/x3.0 (4/5/6) | 1–5000 |
| 🎰 Slots | `/bet slots 100` | x2 pair, x10–x50 triple | 5–2000 |

## Структура БД (4 таблиці)

### `users`
| Поле | Тип | Опис |
|------|-----|------|
| telegram_id | INTEGER UNIQUE | Telegram ID |
| balance | INTEGER | Поточний баланс кредитів |
| total_deposited | INTEGER | Всього поповнено |
| total_wagered | INTEGER | Всього поставлено |
| total_won | INTEGER | Всього виграно |

### `payments`
| Поле | Тип | Опис |
|------|-----|------|
| telegram_payment_charge_id | TEXT UNIQUE | ID платежу (ідемпотентність) |
| stars_amount | INTEGER | Оплачено Stars |
| credits_granted | INTEGER | Зараховано кредитів |
| payload | TEXT | JSON payload |

### `bets`
| Поле | Тип | Опис |
|------|-----|------|
| telegram_id | INTEGER | Хто ставив |
| game | TEXT | coinflip/dice/slots |
| bet_amount | INTEGER | Сума ставки |
| multiplier | REAL | Множник виграшу |
| win_amount | INTEGER | Сума виграшу |
| result | TEXT | win/loss/pending |

### `transactions`
| Поле | Тип | Опис |
|------|-----|------|
| type | TEXT | deposit/bet/win |
| amount | INTEGER | Зміна балансу |
| balance_before | INTEGER | Баланс до |
| balance_after | INTEGER | Баланс після |
| ref_id | TEXT | Посилання на платіж/ставку |
| description | TEXT | Опис транзакції |

## Файли

```
telegram-stars-bot/
├── bot.js          — Express + Webhook + команди + ігри + платежі (791 рядків)
├── database.js     — SQLite: 4 таблиці, CRUD, ставки, транзакції (416 рядків)
├── package.json    — node-telegram-bot-api, express, sql.js, dotenv
├── .env            — BOT_TOKEN, ADMIN_ID, PORT, WEBHOOK_URL, WEBHOOK_SECRET
├── .env.example    — Шаблон
└── README.md       — Ця документація
```
