# Финансы в веб-админке: контракт данных (предложение)

> **Это предложение фронта для бэкенда, а не существующий API.** Ни одного эндпоинта ниже нет, в `frontend/src/api/generated.ts` их типов нет, и руками они туда не добавляются.
>
> Происхождение: FE-353, 07.12.2026. Источники: требования Goodo по финансам (PM-27), задачи FE-353…358 и BE-245…252, BE-295 (бэкенд на эту дату не начат), кадры страницы Figma «Админка · цель (ждёт бэкенд)» (`4346:86809`). Существующие формы сверены с кодом `deploy-machine` `72af1884`.
>
> Документ удаляется, когда API вышел: дальше источник — `generated.ts` и бэкенд.

## 0 · Что открыто у клиента (PM-33)

Ответы не придуманы. Где ответ меняет поля, стоит метка `[PM-33 #N]`.

| # | Вопрос | Что меняет |
| -- | -- | -- |
| 1 | Начисляется ли мастеру ставка за позднюю отмену и неявку? | `payable_sessions`, `accrued_cents`, расходы и маржа, правило в §6 |
| 2 | Вебинары, группы и тренинги для компаний: цена за мероприятие или за участника? Ставка мастера та же? | строки B2B в отчёте, единица счёта в §4, ставки по направлениям |
| 3 | Сотрудник платит сам сверх оплаченного компанией: B2C или B2B, по какой цене? | `segment`, цена записи |
| 4 | Свой состав колонок Excel для 1С? | только файлы выгрузки |
| 5 | Будет ли к запуску оплата частных клиентов в приложении? | база выручки B2C и пояснение под графиком |

## 1 · Общие правила

- **Доступ.** Всё под `/api/v1/admin/finance/…` отдаётся только владельцу инстанса, остальным админам 403 (BE-252, первый шаг). Фронту нужен признак «финансы доступны», чтобы не показывать модуль: до ролей — поле в ответе о текущем пользователе.
- **Деньги.** Целые минорные единицы (`*_cents`, как в нынешнем API) и один код ISO 4217 `currency` на ответ — валюта инстанса (BE-295). Фронт валюту не предполагает.
- **Кто считает.** Бэк отдаёт все суммы, итоги, доли, изменения и счётчики. Фронт только форматирует.
- **Периоды.** `month=YYYY-MM`; половина `half=1|2` (1–15 и 16–конец). Сессия относится к периоду по `scheduled_at` практики в **часовом поясе инстанса**. Такой настройки сейчас нет, а `/admin/revenue` считает месяц в UTC (`backend/app/core/periods.py`): решение за бэком.
- **Доли и изменения** — целые проценты. `null`, когда базы нет (ноль, а для маржи и отрицательное значение прошлого периода).
- **Пустой период** — 200 с нулями и пустыми списками, не 404. 422 — неверный `month`/`half`.
- **Считается от сессий и цен, а не от платежей** (допущение 4 требований Goodo; см. `[PM-33 #5]`).

## 2 · Итог записи — основа всех отчётов (BE-245)

У записи на завершённую практику:

```ts
type Outcome = 'attended' | 'late_cancel' | 'no_show' | 'cancelled_in_time'
interface BookingOutcome {
  outcome: Outcome
  billable: boolean            // платит ли клиент (компания) за эту запись
  segment: 'b2b' | 'b2c'       // b2b: сотрудник компании на практике своей компании [PM-33 #3]
  company_id: string | null    // только для b2b
}
```

`outcome` — что произошло, `billable` — что из этого следует по правилу (§6). Они разделены: при выключенном «неявка оплачивается» неявка остаётся неявкой. BE-245 называет «не оплачивается» одним из итогов; предложение — вывести его в `billable`.

## 3 · FE-353 · Отчёт за месяц (BE-250, BE-251)

Кадр `4250:23485` (gold, ru), `4327:6088` (Goodo, uk). Экран сделан на демо-данных; типы — `frontend/src/api/financeReports.ts`, при расхождении с этой таблицей прав код.

`GET /api/v1/admin/finance/report?month=YYYY-MM`

```ts
interface RevenueFigures {
  sessions: number
  revenue_cents: number
  share_pct: number | null     // доля выручки месяца
  change_pct: number | null    // к прошлому месяцу
}
interface FinanceMonthReport {
  month: string
  currency: string
  segments: Array<RevenueFigures & {
    segment: 'b2b' | 'b2c'
    directions: Array<RevenueFigures & { direction: string; label: string }>
  }>
  revenue_cents: number
  revenue_change_pct: number | null
  billable_sessions: number
  late_cancel_and_no_show_sessions: number   // из billable_sessions
  master_costs_cents: number                 // = итог начислений §5 [PM-33 #1, #2]
  master_costs_share_pct: number | null
  margin_cents: number                       // revenue - master_costs, может быть < 0
  margin_share_pct: number | null
  margin_change_pct: number | null
  series: Array<{ month: string; revenue_cents: number; margin_cents: number }>  // 6 месяцев по `month` включительно, старые первыми
}
```

- `direction` — `value` из справочника направлений инстанса, `label` — готовое название.
- `directions: []` — сегмент не разбит. Кадр и BE-250 разбивают только B2C, B2B идёт одной строкой. Клиент перечислил пять строк, где «B2B-консультации» отдельно от остального: если у компаний будут свои цены на вебинары и группы `[PM-33 #2]`, B2B заполняет `directions` тем же полем.
- Выручка B2C — сессии × цена: консультация по фиксированной цене (§6), остальные направления по цене самой практики (так на кадре «Цены и ставки»). Если к запуску есть оплата в приложении и выручкой B2C считаются платежи `[PM-33 #5]`, поля те же, меняется расчёт и пояснение под графиком.
- `segments: []` — в месяце нет оплачиваемых сессий.

Выгрузка: `GET /api/v1/admin/finance/report/export?month=` → `.xlsx` (с `Content-Disposition`), с тем же доступом. Колонки `[PM-33 #4]`. Кнопка на экране выключена, пока эндпоинта нет.

## 4 · FE-354 · К выставлению компаниям (BE-248, BE-251)

Кадры `4250:23832`, `4327:6402`.

`GET /api/v1/admin/finance/invoices?month=&half=`

```ts
type InvoiceStatus = 'open' | 'due' | 'issued'   // период идёт / к выставлению / выставлен
interface InvoiceRow {
  company_id: string
  company_name: string
  sessions: number                  // только billable
  price_state: 'single' | 'mixed' | 'missing'
  unit_price_cents: number | null   // null при mixed и missing
  amount_cents: number | null       // null при missing
  status: InvoiceStatus
  issued_at: string | null
}
interface Invoices {
  month: string; half: 1 | 2; period_start: string; period_end: string; currency: string
  items: InvoiceRow[]
  total_sessions: number
  total_amount_cents: number
}
```

`GET /api/v1/admin/finance/invoices/{company_id}?month=&half=` — разбивка, по которой проверяется сумма:

```ts
interface InvoiceDetail extends InvoiceRow {
  month: string; half: 1 | 2; currency: string
  counts: { attended: number; late_cancel: number; no_show: number }  // фильтры кадра
  lines: Array<{
    booking_id: string; practice_id: string; practice_title: string
    scheduled_at: string; member_name: string
    outcome: 'attended' | 'late_cancel' | 'no_show'
    price_cents: number | null
  }>
}
```

- Без пагинации: одна компания за полмесяца.
- `PUT /api/v1/admin/finance/invoices/{company_id}?month=&half=` с `{ issued: boolean }` → `InvoiceRow`. 409, если период ещё идёт.
- Выгрузка: `…/invoices/export?month=&half=` (сводка) и `…/invoices/{company_id}/export?month=&half=`.
- Если цена для компаний за мероприятие `[PM-33 #2]`, строка счёта — мероприятие, а не запись: `lines` и `sessions` меняют смысл.
- Вопрос бэку: что делать, когда итог записи исправили после «выставлен». Предложение: при отметке фиксировать строки и сумму, а расхождение отдавать признаком `changed_since_issue`.

## 5 · FE-355 · Начисления мастерам (BE-249, BE-251)

Кадры `4250:24153`, `4327:6689`.

`GET /api/v1/admin/finance/accruals?month=`

```ts
type PayoutStatus = 'paid' | 'partial' | 'due'
interface AccrualRow {
  master_id: string
  name: string
  methods: string[]                    // подпись под именем
  attended: number
  late_cancel_and_no_show: number
  payable_sessions: number             // «к начислению» [PM-33 #1]
  rate_state: 'single' | 'mixed' | 'missing'
  rate_cents: number | null            // null при mixed и missing [PM-33 #2]
  accrued_cents: number
  paid_cents: number | null            // см. ниже
  payout_status: PayoutStatus | null
}
interface Accruals {
  month: string; currency: string
  items: AccrualRow[]
  totals: {
    masters: number
    attended: number
    late_cancel_and_no_show: number
    payable_sessions: number
    accrued_cents: number
    average_rate_cents: number | null
    paid_cents: number | null
    remaining_cents: number | null
  }
}
```

- Ставка — та, что действовала на дату сессии.
- **Откуда брать выплаты, не определено.** Кадр показывает «Выплата», «Уже выплачено» и остаток; BE-249 упоминает «выплачено» только для карточки мастера. Нынешние заявки на вывод относятся к балансу из оплат в приложении, а не к начислениям по ставкам. Пока источника нет, поля `paid_*`, `payout_status`, `remaining_cents` — `null`, и фронт прячет колонку и плитку. Нужен ответ: отмечает ли владелец выплату вручную.
- Выгрузка: `…/accruals/export?month=`.

Карточка мастера (плитки) — `GET /api/v1/admin/finance/accruals/{master_id}?month=`:

```ts
interface MasterAccrual {
  month: string; currency: string
  sessions: number                     // к начислению в месяце
  sessions_change: number | null       // в штуках к прошлому месяцу («+9»)
  rate_state: 'single' | 'mixed' | 'missing'
  rate_cents: number | null
  accrued_cents: number
  paid_total_cents: number | null
  last_paid_at: string | null
}
```

## 6 · FE-356 · Цены и ставки (BE-246, BE-245)

Кадры `4250:24962`, `4327:7409`, карточка мастера `4250:20420`.

```ts
interface PricePeriod {
  amount_cents: number
  effective_from: string          // дата, пояс инстанса
  effective_to: string | null     // null — действует сейчас или в будущем
  changed_by_name: string
}
interface Priced {
  current: PricePeriod | null     // null — ещё не задана
  history: PricePeriod[]          // новые первыми
}
interface BillableRule {
  late_cancel_threshold_hours: number      // по умолчанию 24
  late_cancel_billable: boolean            // по умолчанию true
  no_show_billable: boolean                // по умолчанию true
  master_paid_late_cancel: boolean         // [PM-33 #1], на кадре по умолчанию «да»
  master_paid_no_show: boolean             // [PM-33 #1]
}
interface Prices {
  currency: string
  b2c_consultation: Priced
  default_master_rate: Priced
  rate_distribution: Array<{ rate_cents: number; masters: number }>   // «12 мастеров по …»
  companies: Array<{ company_id: string; company_name: string; current: PricePeriod | null }>
  rule: BillableRule
  platform_commission_pct: number          // только показ
}
```

| Запрос | Тело | Ответ |
| -- | -- | -- |
| `GET /api/v1/admin/finance/prices` | — | `Prices` |
| `POST …/finance/prices/b2c-consultation` | `{ amount_cents, effective_from }` | `Priced` |
| `POST …/finance/prices/default-master-rate` | то же | `Priced` |
| `GET`, `POST …/finance/masters/{master_id}/rate` | то же | `Priced` |
| `GET`, `POST …/finance/companies/{company_id}/price` | то же | `Priced` |
| `PUT …/finance/billable-rule` | `BillableRule` | `BillableRule` |

- Новое значение действует с `effective_from`; старые записи истории не переписываются.
- Предложение: 409, если `effective_from` задевает период с выставленным счётом или сделанной выплатой. Задним числом всё остальное разрешено: при запуске цены вводят позже первых сессий.
- На кадре один переключатель начисления мастеру («за позднюю отмену»), про неявку отдельного нет. Два поля заведены, потому что `[PM-33 #1]` спрашивает о двух случаях.
- Если за вебинары, группы и тренинги ставка своя `[PM-33 #2]`, `Priced` мастера и ставка по умолчанию получают ключ `direction`.

## 7 · FE-357 · Компании (BE-247)

Кадры `4250:21040` (список), `4250:21314` (карточка). Компания — школа с `kind: 'company'`.

Расширение `GET /api/v1/admin/schools` (сейчас: `limit`, `offset`; в строке `id, name, curator{user_id, display_name}, masters_count, students_count, is_active, created_at`):

- параметры `kind=school|company`, `is_active`, `search` (название, куратор);
- в строке `kind`, `curator.title: string | null` («HR», «мастер»), `session_price_cents: number | null`;
- в ответе `currency`, `finance_visible: boolean` (без доступа к финансам цена `null`) и `counts: { all, school, company, frozen }` для вкладок.

Новое:

| Запрос | Смысл |
| -- | -- |
| `GET /api/v1/admin/schools/{id}` | строка списка и `contact_email`, `contract_number`, `contract_date`, `employees_count`, `active_employees_count` |
| `POST /api/v1/admin/schools` | `{ name, kind: 'company', curator_user_id, contact_email, contract_number, contract_date }` |
| `PATCH /api/v1/admin/schools/{id}` | `kind` и реквизиты |
| `GET`, `POST`, `DELETE …/schools/{id}/employees` | список (`limit`, `offset`), добавить по `user_id`, убрать |
| `GET /api/v1/admin/finance/companies/{id}/invoices` | счета по половинам: `{ month, half, period_start, period_end, sessions, amount_cents, status }`, новые первыми |

Вопросы бэку:

- Куратор компании на кадре — HR, а не мастер. Сейчас куратор школы — мастер.
- «Активны 52» из сотрудников: что считать активностью и за какой срок.
- Приглашает ли сотрудников админ по списку пользователей или нужны ссылки-приглашения.

## 8 · FE-358 · Участники на карточке практики (BE-245)

Кадр `4250:21961`. Расширение `GET /api/v1/admin/practices/{id}`.

Сейчас в `roster` только неотменённые записи (`user_id, name, avatar_url, status`). **Отменённые нужно добавить**: без них нет ни поздней отмены, ни «отменил вовремя».

```ts
interface RosterEntry {
  // нынешние поля плюс:
  booking_id: string
  username: string | null
  segment: 'b2b' | 'b2c'                 // [PM-33 #3]
  company_name: string | null
  outcome: Outcome | null                // null — практика ещё не завершена
  billable: boolean | null
  cancelled_at: string | null
  cancel_notice_minutes: number | null   // «за 3 ч до начала», считает бэк
  override: { by_name: string; at: string; reason: string } | null
}
// в ответе практики:
outcome_counts: { attended: number; late_cancel: number; no_show: number; cancelled_in_time: number; billable: number } | null
late_cancel_threshold_hours: number      // для текста правила
```

`PUT /api/v1/admin/practices/{id}/roster/{booking_id}/outcome` с `{ outcome: Outcome, reason: string }` → `RosterEntry`. `reason` обязателен. 409, если практика не завершена. Исправление после выставленного счёта — см. вопрос в §4.

Это данные модуля «Практики», не финансов: цены здесь нет.

## 9 · Демо-режим фронта

Сделан только отчёт §3. Цифры выдуманы (гривна) и лежат в отдельном ленивом модуле. Включается переменной сборки `VITE_FINANCE_DEMO=true`, по умолчанию выключен; в обычной сборке модуля нет (`pnpm build:matrix` это проверяет). Опции инстанса демо не включают, и деплой-машина переменную не передаёт.

Когда выйдет API: `getFinanceMonthReport` становится запросом, `consoleFinanceReports` отвечает по доступу пользователя, демо-модуль, переменная и проверка матрицы удаляются.
