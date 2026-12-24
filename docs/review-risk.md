# Ревью по уровню риска

Ruling владельца 2026-11-27 (FE-279). Каждый PR несёт уровень ревью R1, R2 или R3. От уровня зависит, сколько читает ревьюер: от «проверено тем, что работает» до каждой строки. Минимальный уровень по диффу считает CI (`.github/scripts/risk-floor.mjs`, задание `review risk floor`), и понизить его нельзя.

## Уровни

### R1 · проверено тем, что работает

Входит, если **все** файлы диффа из этого списка:
- проза и картинки в `docs/**`, `diagrams/**`, `Design_prototype/**`, `*.md` в корне — кроме документов-правил (ниже);
- `*.css`, тексты `frontend/src/locales/**/*.json`, `frontend/tokens.json`, картинки и шрифты `frontend/public/**`;
- тесты (`*.test.ts`, `*.test.mjs`, `frontend/e2e/**/*.spec.ts`), кроме тестов гейтов в `.github/scripts`, `frontend/scripts`, `frontend/eslint-rules`;
- правки `.vue` на 150 изменённых строк или меньше в сумме по PR;
- сокращение allowlist e2e.

Ревью-треда нет. Перед мержем проверить:
1. CI зелёный, `visual — verdict` зелёный.
2. В PR есть доказательство: картинки gold и goodo для UI, вывод теста для логики.
3. Нет признаков ослабленных проверок: удалённых `expect`, `skip`, поднятых бюджетов.

Каждый 5-й влитый PR уровня R1 получает полное ревью уровня R2. Это выборочный контроль: он показывает, не занижают ли уровень.

### R2 · одно независимое ревью поведения

Уровень по умолчанию: всё, что не R1 и не R3. Сюда входят экраны, composables, сторы, кит `velo-ui` и скрипты сборки без секретов. Сюда же входят **документы-правила**, которые агенты исполняют как код: `docs/delivery.md`, `docs/testing.md`, `docs/figma-protocol.md`, `docs/frontend-comments.md`, этот файл, `docs/agents/**`, `docs/ci/**`, шаблон PR и `tz-*.md`.

Ревью делает отдельный тред-ревьюер, а не автор и не оркестратор: собственное ревью оркестратора пропустило major-находки в #141–#143. Ревьюер прослеживает изменённые асинхронные ходы и переходы состояния. Он проверяет, что тесты покраснеют при регрессии. Шаблоны и тесты он читает выборочно. Правки после ревью сверяет через `git range-diff`.

### R3 · построчно

Входит, если дифф трогает чувствительную зону (таблица ниже) или изменение необратимо: строка `**Дверь:** односторонняя` в PR сама поднимает минимум до R3. Понизить уровень нельзя.

1. Ревьюер читает **каждую изменённую строку** в чувствительных файлах. В итоге ревью он перечисляет эти файлы. Остальной дифф он ревьюит как R2.
2. Ревьюер сам запускает тесты и разбирает сценарий отказа: ошибка сети, повтор, чужая роль, пустой ответ.
3. Обратимое изменение (откат ревертом) вливает оркестратор после чистого построчного ревью. Необратимое — только по слову владельца. Необратимое — это смена формата кэша, хранилища или service worker на устройстве, удаление данных, внешний контракт, публикация. Поле «Дверь» в шаблоне PR называет его «односторонняя».

Совет исполнителю: выносите чувствительную часть в отдельный маленький PR. Тогда построчно читать придётся десятки строк, а не тысячи.

## Что блокирует ревью

FE-520. Для ревьюера любого уровня. Мерж держат `blocking:`, `decision_needed:` и названный риск в «Не смог проверить» (пункт, для проверки которого нужны телефон, Telegram или iOS, вместо этого уходит в сводку владельцу). `blocking:` здесь шире, чем «сборка, безопасность, критерий приёмки»: решает этот список.

`blocking:` — названы `file:line` и сценарий «что сделать или подать → что выйдет не так», и это одно из:
- **Поведение.** Пользователь видит неверное, действие не проходит или проходит дважды, сломалось то, что работало на базе. В документе-правиле поведение — это действия агента, который ему следует. Два случая — `suggestion:` (решение владельца): мелькание, которое исправляет следующий ответ сервера и которое ничего не записывает; нарушенная норма вёрстки, при которой действие всё же проходит (зона нажатия меньше 44 px).
- **Безопасность и данные.** Чужой доступ, утечка, потеря, порча, перезапись.
- **Деньги.** Неверные сумма, валюта, комиссия, выплата или доступ к платному.
- **Критерий приёмки** из issue не выполнен.
- **Тест.** Убери добавленную или изменённую PR логику — все тесты зелёные (`docs/testing.md`, правило 5). Или новый либо изменённый тест — находка по разделу «Тест, который ничего не доказывает» там же (признаки а–в). Или после удалённого `expect` или нового `skip` поведение никто не держит.
- **Проверки.** Падает сборка или CI, либо проверку выключили или ослабили без причины в PR.

Малая правка или редкий сценарий не делают такую находку `nit:` или `suggestion:`. Сценарий подозреваешь, но подтвердить не смог — не понижай, а впиши в «Не смог проверить»: «если X не так, то Y сломается».

`decision_needed:` — выбор не следует из issue, правил и кода: они молчат или расходятся, либо дифф отступил от задачи. Что можно проверить самому, сначала проверь.

`suggestion:` — настоящее замечание, которое не `blocking:` и не `decision_needed:`: читаемость, скорость, упрощение, правило проекта без видимого эффекта, два случая из «Поведения». Мерж не держит.

`nit:` — исправят его или нет, поведение, данные, тесты и действия агента те же: опечатка в комментарии или документе, имя, порядок, перенос строки. Не больше 3 на весь вердикт, обе оси вместе. Лишние выбрось, а не переводи в `suggestion:`. Ради одних `nit:` новый head не пушат.

Не репортить (сверх таблицы «Что проверка уже доказала»). Список не отменяет `blocking:`: дыру в безопасности, данных или деньгах, которую PR внёс или сделал достижимой, репортят всегда, а подделанный ввод и старые данные на устройстве — допустимый сценарий.
- замену на равноценное по вкусу, без правила проекта и без сценария;
- то, что PR не менял и не сделал достижимым. Дыру в безопасности, данных или деньгах и сломанное действие вне диффа назови в конце строкой «Вне PR: …», мерж она не держит;
- вход или состояние, которых контракт не даёт;
- защиту, абстракцию или тест «на будущее», которых не требуют ни задача, ни правила;
- то, что задача оставила за рамками или владелец уже решил.

## Что проверка уже доказала

FE-507. Ревьюер любого уровня (и сверка R1) не перепроверяет факт из таблицы, если названная проверка прошла на текущем head PR. Таблица называет только то, что проверка решает целиком. Остальная часть пункта ревью остаётся ревьюеру. Факт, который проверка покрывает лишь частично, в таблицу не входит. Источник правды о том, что проверка решает, — файлы из колонки «Источник».

Таблица действует при трёх условиях:
- Задание с этим именем прошло (`pass` в `gh pr checks <N>`), а не пропущено. `CI — gate` считает пропущенное задание успехом. На правке только комментариев идут лишь `scope`, lint, format и `CI — gate`; на правке только `docs/` — лишь `scope` и `CI — gate`.
- Дифф не меняет файл из колонки «Источник», скрипты `lint`, `verify`, `test`, `typecheck`, `build` в `package.json` обоих пакетов, `.github/workflows/**` и `.github/scripts/**`. Часть этих файлов уровень до R3 не поднимает: PR уровня R2 может выключить правило, а проверка останется зелёной.
- Дифф не добавляет директиву, которая выключает проверку: `eslint-disable`, `oxlint-disable`, `stylelint-disable`, `@ts-expect-error`. Такая строка — находка ревью. Выключенное правило в этом файле ничего не доказывает. `@ts-ignore` и `@ts-nocheck` не пропускает сам lint (`typescript/ban-ts-comment`).

| Пункт ревью | Что доказано | Проверка | Источник |
|---|---|---|---|
| Прогон `pnpm verify` и `pnpm build` | lint, формат и типы обоих пакетов, весь vitest приложения и кита, сборка кита и приложения. CI гоняет их на head, слитом с базой | `lint — eslint budget / format`, `format — prettier`, `typecheck — vue-tsc`, `test — merge + coverage ratchet`, `test — @velo/ui`, `build — @velo/ui / app + build-log gate` | `.github/workflows/ci.yml`, `package.json` обоих пакетов |
| Не сломана сборка golden | собирается каждая ячейка матрицы: golden × каждая редакция `editions.json`, каждый скин | `matrix — gate` | `frontend/scripts/build-matrix.mjs`, `editions.json` |
| R1, п. 3: нет поднятых бюджетов | PR с меткой `review:R1` не ослабляет `lint-budget.json`, `bundle-budget.json`, `coverage-budget.json` и не растит allowlist e2e: любое из этого поднимает минимум до R3 | `review risk floor` | `.github/scripts/risk-floor.mjs` (`BUDGETS`, `GROWS_WEAKER`) |
| `backend/**` не тронут | PR с меткой `review:R1` или `review:R2` не трогает `backend/**`: зона «Бэкенд» поднимает минимум до R3 | `review risk floor` | `.github/scripts/risk-floor.mjs` (`SENSITIVE`) |
| Граница кита | `packages/velo-ui/src` не импортирует `@/…` и `frontend/…`. В `frontend/src` пакет `@velo/ui` импортируют только `src/components/ui/**`, `src/components/icons/**`, `useKeyboardFieldScroll.ts` и `useLoadingHold.ts` | `lint — eslint budget / format` | `eslint.config.js` обоих пакетов (`no-restricted-imports`), `frontend/scripts/lint-budget.mjs` |
| Комментарии на английском | в комментариях `frontend/src` и `packages/velo-ui/src` (вместе с тестами), `*.mjs` верхнего уровня `frontend/scripts` (без `lib/`), `vite.config.ts`, `eslint.config.js` и `env.d.ts` нет кириллицы, кроме `src/locales/**`, `src/api/generated.ts` и `*.generated.ts` | `lint — eslint budget / format` | `frontend/scripts/no-cyrillic.mjs`, проверка (b) |
| Токены вместо сырых значений | в `<style>` и `.css` приложения и кита нет hex-цвета; исключения — `src/styles/variables.css` и `src/components/icons/IconMoodScale*.vue`. `font-size`, `border-radius`, `box-shadow`, `font-family`, `font` берут `var(--…)`. `font-weight`, `line-height`, `letter-spacing` берут только разрешённые значения | `lint — eslint budget / format` | `.stylelintrc.json` обоих пакетов, `frontend/scripts/css-lint.mjs` |
| Нет `any` | в TS и Vue приложения и кита нет явного `any` и `as any` | `lint — eslint budget / format` | `eslint.config.js` обоих пакетов (`@typescript-eslint/no-explicit-any`), `frontend/scripts/lint-budget.mjs` |
| Хост-API только через `@/platform` | `window` и `document` в `frontend/src` есть только в `src/platform/**`, `src/main.ts` и тестах | `lint — eslint budget / format` | `frontend/eslint.config.js` (`no-restricted-globals`), `frontend/scripts/lint-budget.mjs` |
| R1, п. 3: нет `skip` | в vitest-тестах `frontend/src` нет `.skip` и `.only`. `skipIf`, `runIf` и `ctx.skip()` с маркером `// skip: FE-…` проходят и остаются ревьюеру | `lint — eslint budget / format` | `frontend/.oxlintrc.json` (`vitest/no-disabled-tests`, `vitest/no-focused-tests`) |
| DTO бэка — из API-типов | в `src/api/*.ts` нет ручного `export interface` или `export type` с именем, которое уже экспортирует `generated.ts` | `lint — eslint budget / format` | `frontend/scripts/api-type-dupes.mjs` |

### Кандидаты в скрипты

Пункты ревью с ответом «да/нет», которых в CI нет:
- **Удалённый `expect`** (R1, п. 3). В тестовых файлах диффа строк `-` с `expect(` больше, чем строк `+`.
- **Доказательство в PR** (R1, п. 2). Дифф трогает `.vue`, `.css` или `tokens.json`, а в разделе «Проверено на скинах» нет картинок gold и goodo. Скрипт видит только наличие; что картинка доказывает, решает ревьюер.
- **Директива, которая выключает проверку** (условие таблицы). В диффе добавлен `eslint-disable`, `oxlint-disable`, `stylelint-disable` или `@ts-expect-error`. Сейчас `lint-budget.mjs` ловит только выключение тестовых правил в тестах.
- **Тест на исправленный баг.** Код выхода `pnpm test:proof` в fix-PR (`docs/testing.md`, раздел «Где это проверяется»). Признак fix-PR для CI ещё не выбран.
- **Сырой цвет** (токены). `rgb()`, `rgba()`, `hsl()` в CSS stylelint не ловит. Вне `variables.css` их нет, так что правило вводится сразу без бюджета. Числовых `z-index` в CSS 25: им нужен бюджет.

## Чувствительные зоны

Источник правды — `SENSITIVE` в `risk-floor.mjs`. Таблица — его пересказ. Тест зоны (`*.test.ts`, `*.test.mjs`, `e2e/**/*.spec.ts`) уровень не поднимает. Исключение — тесты гейтов (`.github/scripts`, `frontend/scripts`, `frontend/eslint-rules`). Маски вида `*payout*` действуют внутри `frontend/src/**` для `.vue` и `.ts`.

| Зона | Что поднимает до R3 |
|---|---|
| Авторизация и сессия | `platform/{session,session-token,session-memo,browser-login,telegram,telegram-sdk,launch,standalone}.ts`, `stores/auth.ts`, `composables/{useAuth,useRoleFreshness}.ts`, `router/{guards,deepLinks}.ts`, `App.vue` (вход и заглушка веб-версии), `views/OpenLinkView.vue`, `views/auth/{TelegramLoginView,TelegramPendingView,TelegramLinkForm,EmailLoginForm,EmailRegisterForm,EmailResetForm,EmailCodeField,NewPasswordField}.vue`, `views/auth/{webStub,emailAuth,telegramPending}.ts`, `views/user/security/{SecurityEmailBlock,SecurityPasswordBlock,SecuritySessionsBlock,SecurityTelegramBlock}.vue`, `views/user/security/securityNotice.ts`, `api/{client,idempotent,mcpTokens,users,telegramPending,sessions}.ts`, `composables/queries/sessions.ts` |
| Деньги | `api/{payments,promos}.ts`, `stores/balance.ts`, `utils/{commission,currency,priceInput}.ts`, `composables/usePracticePrice.ts`, пакеты сессий (`api/{packages,adminPackages}.ts`, `views/user/packages/**`, `components/console/people/UserPackagesModal.vue`), `components/console/finance/**`, файлы `*payout*`, `*withdraw*`, `*payment*`, `*balance*`, `*promo*`, `*finance*`, `*revenue*`, `*wallet*` |
| Данные пользователя | `platform/{error-reporter,sw-caches}.ts`, `composables/{persistedCache,useFormDraft,diaryDeviceMemory}.ts`, `components/shared/{Composer,DiaryComposer,DiarySearchBar}.vue` (черновик и поиски дневника на устройстве), `composables/queries/persist.ts`, `pwa/precache-shell.ts` |
| Безопасность | `frontend/index.html` (CSP), `frontend/nginx*`, `utils/textHighlight.ts`, добавленный `v-html` или `innerHTML` в `.vue` и `.ts` (кроме тестов) |
| Секреты | добавленная строка с `*_TOKEN`, `*_PAT`, `*_KEY`, `*_SECRET` или `secrets.` вне исходников приложения (`frontend/src`, `packages/*/src`) и вне тестов |
| Внешние пакеты скина и текстов | пин `.github/brand-skins.json`, `platform/{skin,skin-virtual,texts}.ts`, `locales/overlayShape.ts`, `scripts/{validate-skin,validate-texts}.mjs`, `scripts/lib/{skin-package,texts-package,brand-packages,brand-git}.mjs` |
| Сами проверки | рост или удаление allowlist e2e; логика allowance e2e; любая правка `e2e/sweep/routes.ts` (в строках маршрутов живут разрешения сбоев `allow:`, в `fillPath` — логика, которая выбрасывает маршрут); `{vitest,playwright}.config.ts`, `eslint.config.js`, `eslint-rules/**`, `frontend/.husky/**`; скрипты гейтов в `frontend/scripts` (бюджеты, `brand-grep`, `token-audit`, `build-log-gate`, `verify-quick`, `spec-coverage` и его baseline и др.), их логика в `frontend/scripts/lib/{token-audit,build-log-gate,bundle-budget,duration-shard}.mjs` и тесты `frontend/scripts/lib/*.test.mjs`; рост `lint-budget.json` и `bundle-budget.json`, снижение `coverage-budget.json`, удалённое число, удалённый файл или битый JSON бюджета |
| CI, сборка, деплой | `.github/workflows/**`, `.github/scripts/**` (включая сам `risk-floor.mjs` и `review-risk.yml`), `frontend/Dockerfile`, `docker-compose*`, `primer.{yaml,lock}`, `editions.json`, `{frontend,packages/velo-ui}/vite.config.ts`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` |
| Бэкенд | `backend/**` |

Если ревьюер видит риск, которого таблица не ловит, он поднимает уровень вручную. Пример — экран, который сохраняет весь объект по PUT или PATCH (#191).

## Кто ставит уровень и как он виден

- **Исполнитель** пишет строку в разделе «Риск мержа» описания PR: `**Ревью:** R2 — почему`. Для R3 он называет зону.
- **CI** (`review risk floor`) пересчитывает уровень на каждый push, правку описания и смену меток. Правила он берёт из базовой ветки: PR, который правит `risk-floor.mjs`, оценивается прежними правилами. Он ставит метку `review:R1`, `review:R2` или `review:R3` — наибольший из заявленного и минимума; метку ставит CI, вручную её не меняют (ручная правка сразу перевыставляется). Он краснеет, если заявлено ниже минимума, и называет файлы, которые подняли уровень. Без строки PR считается R2.
- **Мерж-гейт оркестратора** не верит метке на слово: он сам пересчитывает уровень правилами из `deploy-machine`, а красная `review risk floor` его останавливает.
- **Поднять** уровень может исполнитель, ревьюер или оркестратор: правкой строки, с причиной комментарием в PR.
- **Понизить** ниже минимума не может никто. Если путь попал в зону зря, зону правят отдельным PR в `risk-floor.mjs` и в этой таблице; такой PR сам уровня R3.

## Если уровень занизили

- **До мержа.** Уровень поднимают, ревью начинается заново на новой глубине. В PR пишут строку «уровень поднят: причина».
- **После мержа.** Баг из PR уровня R1 или R2 поймало бы ревью уровня выше. PR с исправлением добавляет путь или признак в `SENSITIVE` и в таблицу выше. Список зон учится на пропусках.
