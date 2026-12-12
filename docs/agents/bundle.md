# Бюджет бандла: правило для агентов (FE-183)

Размер бандла держит автоматика (`frontend/bundle-budget.json`, правила — `frontend/scripts/lib/bundle-budget.mjs`), владелец за ним вручную не следит. Правило для агента одно:

**Упёрся в бюджет — сначала выясни, что выросло, и только потом думай о лимите. Не поднимай лимит, чтобы позеленел CI.**

## Что проверяет CI

Значения в байтах, 1 кБ = 1000 байт (как печатает Vite).

| Лимит | Что это | Допуск | Что делает CI |
| --- | --- | --- | --- |
| `ceiling` | Потолок цели FE-157: стартовый чанк 150 кБ gzip (`150000`), весь стартовый JS тоже 150 кБ gzip (FE-169), precache 1 МБ (`1000000`) | нет | Выше потолка падает всегда |
| `entryGzip`, `precacheBytes`, `startupGzip` | Плавающий бюджет: gzip `assets/app-*.js`, байты PWA-precache и gzip всего стартового JS (entry, его modulepreload и их статические импорты: под Rolldown это host + app + runtime, FE-169) | ±2 % | Выше бюджета больше чем на 2 % — падает. Ниже больше чем на 2 % — тоже падает и печатает число, до которого опустить бюджет (реальный размер + 1 %) |
| `skinned.entryGzip`, `skinned.precacheBytes`, `skinned.startupGzip` | То же для сборки с пакетом скина (FE-230): ядро нейтральное, прод всегда с пакетом, его фото и шрифт входят в precache. `skinned.package`/`tag` — каким пакетом мерили, `repo` — откуда CI его берёт | ±2 % | `bundle-report --budget` берёт эту строку, если в `dist/` есть `skin/report.json` (его пишет сборка с пакетом). В CI — шаг сборки с публичным `velo-brand` на этом теге: тега ещё нет — уведомление, тег есть, но не скачался — красный шаг |

Понижение закрепляет экономию в том же PR: бюджет не копит запас под следующий рост.

## Метки (workflow `Bundle budget`, job `bundle-budget-guard`)

Лёгкий job без install и сборки сравнивает `bundle-budget.json` базовой ветки и PR. Живёт в своём workflow `.github/workflows/bundle-budget.yml` (FE-206) и перезапускается на смену любой метки. Основной `CI` на метки не реагирует. Смена любой метки перезапускает и workflow `Visual`: он гоняется целиком (FE-234), чтобы статус `visual — verdict` не перекрыл настоящий. Метка вида — `visual-change`, она не из бюджета (`docs/agents/e2e.md`).

| Что выросло | Нужна метка | Кто ставит |
| --- | --- | --- |
| `entryGzip`, `precacheBytes` или `startupGzip` | `bundle-growth` | человек, сверив прирост с целью задачи; агенты, включая тред-оркестратор, не ставят |
| `ceiling.*` | `bundle-ceiling` | только владелец |

Понижение бюджета метки не требует. Агент метки **не ставит** ни на каком PR, кроме временных проверочных PR самой этой защиты.

## Что делать при падении

1. Открыть сводку job `build` (таблица «vs budget» и «vs base»: прирост PR относительно сборки базовой ветки).
2. Найти причину: `node frontend/scripts/bundle-report.mjs --modules` (свой production-билд; `--find <regex>` показывает, в каком чанке модуль, стартовом или ленивом).
3. Убрать причину: сделать импорт ленивым, убрать дубль зависимости, не тащить крупный модуль в стартовый чанк.
4. Если рост оправдан задачей — в описании PR написать, что выросло и на сколько, и попросить человека поставить `bundle-growth`. Файл бюджета в этом PR поднять до реального размера + 1 %.
5. Если упёрлись в потолок — остановиться и спросить владельца. Потолок не двигать.

Сборка падает с `startup layout (FE-169)`: раскладка старта ушла от задуманной (`checkStartupLayout` в `frontend/src/platform/startup-chunk.ts`). Найти модуль: `node frontend/scripts/bundle-report.mjs --modules --find '<regex>'`. Если изменение намеренное (компонент переименован, старт перестроен), обновить `STARTUP_CANARIES` в `frontend/vite.config.ts` или `startupChunkName`.

## Что лежит в стартовом бандле (FE-431)

До FE-431 запас до потолка стартового JS был 0–70 Б (core 68, gold 13, goodo 0). Разбор по сборке: sourcemap чанка `app`, gzip считается по префиксам модулей (оценка, ±3 %).

| Вкладчик (gzip, кБ) | До | Что с ним |
| --- | --- | --- |
| Каталоги ru в ядре (`locales/ru/*.json`, не размечено в sourcemap) | ~30 | `user.json` (12 кБ) стал зоной `user`: -11 кБ из стартового JS |
| `@vue/runtime-core` | 19,4 | нужен |
| `vue-router` | 9,1 | нужен |
| `@intlify/*` и `vue-i18n` | 14,4 | нужен |
| `@vue/reactivity`, `runtime-dom`, `pinia`, `@pinia/colada` | 18,1 | нужны |
| Иконки таббара (School, Diary, Required, Profile, Home, Analytics, Calendar) | ~9 | нужны на первом экране; пути с точностью 3 знака, округление меняет пиксели |
| Таблицы маршрутов `routes/{user,master,console}.ts` | ~4,7 | нужны для сопоставления глубокой ссылки |

Правило зоны `user` (как у `master` и `admin`, `locales/index.ts`):

- Тексты экранов ученика лежат в `ru|en|uk/user.json` и приходят до разрешения маршрута, не в основном бандле.
- Маршрут, который монтирует экран `views/user/` вне записи `/user`, объявляет `meta.catalogs: ['user']`. Записи `/master` и экран `/admin/notifications` объявляют его уже сейчас.
- Файл вне `views/user/`, `views/master/`, `components/masterWeb/` и `ConsoleNotificationsView.vue` не читает ключи `user.*`: `scripts/key-audit.mjs` (проверка зон) краснеет, тест `router/catalogs.test.ts` держит записи маршрутов.
- Каталог зоны не входит в precache: в нём только стартовое замыкание.

Мерить у потолка в docker linux/amd64: на Mac gzip на 0,1–0,9 кБ меньше, чем в CI. Сборку (`pnpm -C frontend build`, для скина пакет в `public/skin` и `vite build`) скопировать и запустить `docker run --rm --platform linux/amd64 -v <frontend>/scripts:/f/scripts:ro -v <frontend>/bundle-budget.json:/f/bundle-budget.json:ro -v <dist>:/d:ro node:24-slim node /f/scripts/bundle-report.mjs --budget --dist /d`.

Рычаги, которые FE-431 не взял (оба не меняют вид, оба ломают прод молча, тесты их не видят):

- `fullInstall: false` в `VueI18nPlugin`: -1,6 кБ, пропадают `<i18n-t>` и `v-t`.
- `vue({ features: { optionsAPI: false } })`: -1,5 кБ, пропадает Options API (сегодня им пользуется только dev-журнал `platform/render-debug.ts`).

Делить precache по ролям не нужно: он уже содержит только стартовое замыкание, а чанки мастера и админа в него не входят.
