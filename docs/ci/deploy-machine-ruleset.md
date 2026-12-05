# Защита ветки `deploy-machine` (FE-222)

> Состояние на 27.11.2026: у репозитория `VELO2026-app/velo` нет ни одного ruleset (`GET /rulesets` → `[]`), классической защиты `deploy-machine` тоже нет (404). Включены все три способа мержа: merge, squash, rebase. Ruleset применяет админ репозитория (`VeloApp2026` или `inzoddwetrust`, роль admin), у `sstark21` права только write. Применять его можно после решения владельца по разделу «Прямые пуши бэка» и после согласования с Zodd.

## Обязательные проверки

| Проверка (точное имя) | Workflow | Что значит |
| --- | --- | --- |
| `CI — gate` | `.github/workflows/ci.yml`, джоб `gate` | Сводный джоб. Ждёт все остальные джобы `ci.yml`: `scope`, lint, format, typecheck, три шарда vitest и `test — merge + coverage ratchet`, `test — @velo/ui`, build с бюджетом бандла, `e2e — Playwright smoke`, `e2e-stack` (sweep на настоящем бэке), `e2e-a11y` (axe-core на настоящем бэке, ячейки gold и goodo), матрицу редакций, `image`, `generated.ts drift`. Зелёный, если `scope` прошёл, а каждый остальной джоб прошёл или пропущен по размеру PR. |
| `bundle budget guard` | `.github/workflows/bundle-budget.yml` | Правило меток бюджета бандла: поднятый бюджет требует метку `bundle-growth`, поднятый потолок — `bundle-ceiling`. Сам размер проверяет build внутри гейта. |
| `visual — verdict` | `.github/workflows/visual.yml`, джоб `visual-verdict` | Вид на gold и goodo: красный при расхождении 19 экранов без метки `visual-change` (FE-234). Запускается всегда, без `paths`-фильтра. |
| `commit subjects` | `.github/workflows/commit-msg.yml`, джоб `subjects` | Тема каждого коммита PR: `KEY-N: …` или `… (owner ГГГГ-ММ-ДД)` (`scripts/check-commit-msg.sh`, FE-226). По теме Linear двигает задачу после мержа. PR ботов и PR ствол → ствол джоб пропускает через `if:`, это засчитывается как успех. |
| `pridem check -- the repository as the deploy machine reads it` | `.github/workflows/primer-check.yml`, джоб `check` | Репозиторий глазами деплой-машины её собственными функциями (`pridem check`, версия -- пин в workflow). Красный -- бокс откажет этому коммиту. Обязательна с BE-239. |
| `backend -- pytest (full suite, backend image)` | `.github/workflows/backend-tests.yml`, джоб `pytest` | Полная сьюта бэка в образе стадии `test`. На PR джоб сам решает, нужна ли сьюта: дифф PR против списка входов сьюты в первом шаге; нет ни одного файла из списка -- шаги пропущены, джоб зелёный, причина в summary. На push в `deploy-machine` сьюта идёт всегда. Обязательна с BE-239: на prod и preview машина тесты продукта не гоняет, доказательство -- этот статус. |

Все проверки отвечают на любом PR в `deploy-machine`:

- у `ci.yml`, `bundle-budget.yml`, `visual.yml`, `commit-msg.yml`, `primer-check.yml` и `backend-tests.yml` нет фильтра путей. Все шесть запускаются на `opened`, `synchronize` и `reopened`; `bundle-budget.yml` и `visual.yml` слушают ещё `labeled` и `unlabeled`. `backend-tests.yml` решает, гонять ли сьюту, внутри джоба (BE-239);
- у каждой обязательной проверки одно статичное имя, без матрицы. Гейт объявлен с `if: always()`: он запускается после успеха, падения, пропуска и отмены остальных джобов;
- пропуск по размеру PR (только `docs/**` или только `backend/**`) гейт засчитывает как пройденный. Падение выше по цепочке всегда видно как падение: `test` → `test-report`, `matrix-plan` / `matrix` → `matrix-gate`, `scope` проверяется отдельно.

Это держит тест `.github/scripts/ruleset-checks.test.mjs` (джоб `scope`): для каждой проверки из [`deploy-machine-ruleset-gate.json`](deploy-machine-ruleset-gate.json) он ищет ровно один джоб с таким именем и падает, если джоб стал матрицей, а у его workflow на `pull_request` появились `paths`, `paths-ignore`, `branches-ignore` или список веток без `deploy-machine`.

**Проверено на настоящих PR.** 27.11, PR #234 (BE-259, BE-260; только `backend/**`, 3 файла): `CI — gate`, `bundle budget guard`, `visual — verdict`, `commit subjects` — `pass`; фронтовые джобы `ci.yml` — `skipping`; в «Expected» ничего нет. 20.11 (#162): только бэк (#165), только docs (#166), красный формат (#167, гейт красный `not green: lint, format`).

### Почему не отдельные джобы

Пропущенный джоб иногда отчитывается не под тем именем, под которым он проходит:

- reusable workflow: запущенный sweep — это джобы `e2e-stack / e2e-stack — <проект> (<скин>) on a real backend` (с FE-240 — по джобу на проект и скин, например `e2e-stack / e2e-stack — sweep (synthetic) on a real backend`), пропущенный — просто `e2e-stack` (видно на PR #160, только docs);
- матрицы: `matrix — ${{ matrix.cell }}` и `test — vitest shard ${{ matrix.shard }}/3` в пропущенном виде, `matrix — golden/ai` в запущенном;
- у `visual — base vs head (<скин>)` имя с выражением и скином, поэтому обязательным его делать нельзя; вместо него обязателен `visual — verdict` (FE-234, ниже).

Если сделать обязательным «запущенное» имя, PR, который этот джоб пропускает, навсегда повиснет в «Expected». Гейт этой ловушки избегает: у него одно имя, и он запускается всегда. Ещё одна причина: переименование или новый джоб не требуют правки ruleset. Новый джоб нужно добавить в `needs` гейта, иначе упадёт `.github/scripts/ci-gate.test.mjs` в джобе `scope`.

### Обязательный статус «visual — verdict» (FE-234)

Решение владельца 24.11: расхождение вида на gold или goodo краснит CI. Статус `visual — verdict` (workflow `Visual`, `.github/workflows/visual.yml`) запускается на каждом PR в `deploy-machine`, под одним именем; красный он при расхождении вида без метки `visual-change`. В `required_status_checks` пишется контекст `visual — verdict` (в [`deploy-machine-ruleset-gate.json`](deploy-machine-ruleset-gate.json) строка уже есть). Применяет админ.

### Что не обязательно и почему

- `visual — base vs head (<скин>)`: имя нестабильно (см. выше); обязателен только `visual — verdict`.

### Выпуск читает этот же список (BE-239)

Кнопка `release` (`.github/workflows/release.yml`) делает тег `vX.Y.Z`, только когда зелёны все проверки из [`deploy-machine-ruleset-gate.json`](deploy-machine-ruleset-gate.json) -- один список на ruleset и выпуск. Проверку, чей workflow слушает push в `deploy-machine` (`CI — gate`, `pridem check -- …`, сьюта бэка), выпуск требует зелёной на самом коммите; проверку, которая идёт только на PR (`bundle budget guard`, `visual — verdict`, `commit subjects`), -- на голове PR, влитого этим коммитом. Коммит прямого пуша (один родитель; BE-285, решение владельца 02.12: бэк -- прямым пушем, веток и PR не будет) PR-проверок не просит: зелёными должны быть проверки пуша, а темы коммитов ствола с прошлого тега выпуск проверяет сам тем же `scripts/check-commit-msg.sh --ci`, что и `commit subjects` (коммиты машины, `@pridem.invalid`, не судятся -- как PR бота). Какая из двух, `.github/scripts/release-gate.mjs` читает из workflow, а не из своего списка. Новая обязательная проверка попадает в выпуск строкой в этом JSON.

## Ruleset

Два ruleset, потому что обход (`bypass_actors`) задаётся на весь ruleset, а не на отдельное правило. Запреты на удаление и force-push не обходит никто. Обход для PR и проверок есть только там, где он нужен.

**A. Ветка** — [`deploy-machine-ruleset-branch.json`](deploy-machine-ruleset-branch.json), обходов нет:

- `deletion` — ветку нельзя удалить;
- `non_fast_forward` — нельзя сделать force-push.

Ни админ, ни ключ записи машины этого не обходят. Если в аварии нужно переписать историю, админ временно выключает ruleset A (команда ниже).

**B. Мерж** — [`deploy-machine-ruleset-gate.json`](deploy-machine-ruleset-gate.json):

- `pull_request` — изменения идут через PR, одобрение не требуется (`required_approving_review_count: 0`), разрешён только merge-коммит (`allowed_merge_methods: ["merge"]`, как сейчас). Squash и rebase в кнопке мержа пропадут.
- `required_status_checks` — `CI — gate`, `bundle budget guard`, `visual — verdict` (FE-234), `commit subjects` (FE-226), `pridem check -- the repository as the deploy machine reads it` и `backend -- pytest (full suite, backend image)` (BE-239) от GitHub Actions (`integration_id: 15368`: проверку с тем же именем от другого приложения GitHub не засчитает). `strict_required_status_checks_policy: false` — ветке PR не обязательно быть на вершине `deploy-machine`. Оркестратор и так делает update-branch перед мержем, а строгий режим выстраивал бы все мержи в очередь.
- `bypass_actors`:
  - роль Repository admin (`RepositoryRole` 5) и владельцы организации (`OrganizationAdmin`) в режиме `pull_request`. Они могут влить PR с красной проверкой, явно отметив обход в кнопке мержа (это пишется в журнал), но напрямую пушить не могут. Это аварийный выход для варианта (a), см. ниже;
  - deploy key (`DeployKey`, `always`). Машина на сервере роли test при расхождении типов коммитит `generated.ts` от имени `velo-types` (`primer.yaml`, `types.commit_as`) поверх выкаченного коммита и обычным push отправляет его в ветку сервера ключом записи (`pridem/steps/types.py`, DM-63). Без этого исключения push отклонится, и шаг `types` останется несделанным (`incomplete`).

**Остаточный риск обхода через deploy key.** Обход действует для любого deploy key с правом записи, а не только для коммитов `velo-types`. Машина пушит один коммит с одним путём (`types.out`), без `--force`; что ещё может пройти этим ключом мимо гейта, решает машина, а не этот ruleset. Force-push и удаление ключ сделать не может: они в ruleset A. Чтобы закрыть риск совсем, машина должна отправлять `generated.ts` через PR, а не push -- это вопрос к Праймеру, не к этому ruleset.

`sstark21` (write) и агенты фронта в исключения не входят: им PR с красным гейтом не влить.

## Прямые пуши бэка: решение владельца

На 27.11, с 01.11 в `deploy-machine` было 54 прямых коммита от `inzoddwetrust`, 2 от `velo-bot` и 3 от `sstark21` (02–03.11, до перехода фронта на PR). После 21.11 (мерж #162): 4 прямых коммита бэка (22–23.11) и 75 мержей PR. Бэковые PR после 21.11 (#232–#234) открывал фронт по исключению владельца. Обязательные проверки в ruleset действуют на любое обновление ветки, а не только на PR: пуш коммита, у которого нет зелёного `CI — gate`, будет отклонён. Значит, прямые пуши без исключения перестанут работать.

**`commit subjects` и бэк.** 13 из 54 прямых коммитов `inzoddwetrust` с 01.11 не проходят `scripts/check-commit-msg.sh` (нет `KEY-N:`). При варианте (a) у таких коммитов в PR `commit subjects` красный: тему нужно писать `BE-NNN: …` или `… (owner ГГГГ-ММ-ДД)`. Локальный хук `commit-msg` ставится вместе с хуками фронта (`frontend/.husky`).

| | (a) бэк на PR | (b) бэк в исключениях (bypass) | (c) проверки только для PR, прямой пуш остаётся |
| --- | --- | --- | --- |
| Как задать | A и B как есть (админ в B в режиме `pull_request`) | A как есть; в B у админа режим `always` (команда ниже) | в ruleset нет «только для PR»: правило проверок действует и на пуш. Можно только дать в B обход роли Write, тогда красный PR сможет влить и фронт. Защиты нет |
| Бэк | PR → гейт ~3 мин на PR только с `backend/**` (scope, drift, sweep, a11y) → мерж. `backend-tests` (~5-8 мин) обязателен с BE-239: PR, который задевает входы сьюты, ждёт её конца. Тема коммита — `BE-NNN: …`. PR с `backend/**` мерж-гейт оркестратора не вливает: вливает Zodd | пушит как сейчас (fast-forward); CI запускается на пуше уже после факта | как сейчас |
| Фронт | только через зелёный гейт | только через зелёный гейт | на деле не защищён |
| Поломка API бэком | ловит sweep на PR бэка до мержа | доходит до ветки. Дальше sweep краснеет на **каждом** фронтовом PR (PR собирается вместе с текущим бэком), и очередь фронта стоит, пока бэк не починит | то же, что (b) |
| force-push и удаление | запрещены всем (ruleset A) | запрещены всем (ruleset A): обход админа в B их не касается | запрещены всем (ruleset A) |
| Цена для бэка | привычка к PR и ~3 мин ожидания на коммит, с изменением бэка -- до конца сьюты; аварийный мерж — с отметкой обхода | нет | нет |

**Решение владельца 02.12 (BE-285): бэк -- прямым пушем, новых веток и PR не будет никогда.** Рекомендация ниже -- история выбора. Выпуск (`release`) принимает коммит прямого пуша (раздел про выпуск выше).

**Рекомендация (до решения): (a).** Sweep запускается на бэковых изменениях как раз затем, чтобы переименованное поле не сломало экран. При (b) и (c) поломку бэка увидит первый же фронтовый PR, и блокироваться будет он, а не виновный коммит. Если Zodd не готов перейти на PR сразу, можно начать с (b) и переключиться на (a) позже: ruleset A не меняется, в B меняется только режим обхода админа (команды `PUT` ниже).

## Команды для админа

Выполняются из корня репозитория, под учёткой админа (`gh auth status` должен показать `VeloApp2026` или `inzoddwetrust`).

Ruleset A (одинаков для обоих вариантов):

```sh
gh api --method POST repos/VELO2026-app/velo/rulesets --input docs/ci/deploy-machine-ruleset-branch.json
```

Ruleset B, вариант (a):

```sh
gh api --method POST repos/VELO2026-app/velo/rulesets --input docs/ci/deploy-machine-ruleset-gate.json
```

Ruleset B, вариант (b) (админ пушит напрямую):

```sh
jq '(.bypass_actors[] | select(.actor_type == "RepositoryRole" or .actor_type == "OrganizationAdmin") | .bypass_mode) = "always"' \
  docs/ci/deploy-machine-ruleset-gate.json \
  | gh api --method POST repos/VELO2026-app/velo/rulesets --input -
```

Проверить, что применилось:

```sh
gh api repos/VELO2026-app/velo/rulesets --jq '.[] | "\(.id) \(.name) \(.enforcement)"'
gh api repos/VELO2026-app/velo/rules/branches/deploy-machine --jq '.[].type'
# deletion, non_fast_forward, pull_request, required_status_checks
```

Сменить вариант ruleset B (ID из первой команды выше; `<ID_B>` — тот, что `PR only, required checks`):

```sh
# (b) -> (a): обход админа только через PR
gh api --method PUT repos/VELO2026-app/velo/rulesets/<ID_B> --input docs/ci/deploy-machine-ruleset-gate.json

# (a) -> (b): обход админа всегда
jq '(.bypass_actors[] | select(.actor_type == "RepositoryRole" or .actor_type == "OrganizationAdmin") | .bypass_mode) = "always"' \
  docs/ci/deploy-machine-ruleset-gate.json \
  | gh api --method PUT repos/VELO2026-app/velo/rulesets/<ID_B> --input -
```

Отключить ruleset в аварии, не удаляя (`<ID>` — A или B):

```sh
gh api --method PUT repos/VELO2026-app/velo/rulesets/<ID> -f enforcement=disabled
```

## Проверка после применения

1. Открыть черновой PR из ветки фронта с намеренно красным джобом (например, сломать формат одного файла). В кнопке мержа должно быть «Required statuses must pass», `gh pr merge` от `sstark21` должен отказать. Закрыть PR, удалить ветку.
2. PR только с `docs/**`: `CI — gate`, `bundle budget guard`, `visual — verdict`, `commit subjects` и `pridem check -- …` зелёные за минуту; `backend -- pytest …` зелёный без сьюты (в summary: «not run»); мерж доступен.
3. `git push --force` в `deploy-machine` отклоняется у всех, админа включительно (ruleset A).
4. Вариант (a): прямой `git push` в `deploy-machine` отклоняется и у админа.

## Что изменится в работе

- Стопки PR: CI не запускается на PR в ветку, отличную от `test` и `deploy-machine`. После смены базы на `deploy-machine` нужен новый пуш или update-branch, иначе гейт так и не появится. Скрипт `merge-stack.sh` оркестратора уже делает update-branch.
- Мерж-гейт оркестратора на 27.11 ждал четыре статуса: `CI — gate`, `visual — verdict`, `bundle budget guard`, `commit subjects`. С BE-239 ruleset требует ещё `pridem check -- …` и сьюту бэка; гейт оркестратора настраивается вне репозитория, до его настройки мерж без этих двух откажет ruleset. `e2e-stack` не информационный: он внутри `CI — gate`.
- `visual — base vs head (<скин>)` информационные: решает `visual — verdict`.
- Красный экран в sweep отправляется в карантин только с задачей (`docs/testing.md`, правило 22).
