# Защита ветки `deploy-machine` (FE-222)

> **Состояние на 07.12.2026**
>
> - Ruleset A включён 07.12 (id `28928765`): `deploy-machine` нельзя удалить и переписать force-push, обходов нет.
> - Ruleset B (изменения через PR и обязательные проверки) **не включён**: отложен решением владельца 07.12. GitHub не требует ни PR, ни зелёных проверок. Красный PR не вливает мерж-гейт оркестратора. Кнопка `release` проверяет коммит перед тегом, но у коммита прямого пуша проверок PR (`bundle budget guard`, `visual — verdict`) нет, и она их не спрашивает.
> - Админы репозитория: `VeloApp2026`, `inzoddwetrust`, `sstark21`. Агенты фронта ходят в GitHub под `sstark21` и имеют те же права.
> - Включены все три способа мержа: merge, squash, rebase.

## Обязательные проверки

Это список ruleset B и кнопки `release`. Пока B не включён, GitHub эти проверки не требует.

| Проверка (точное имя) | Workflow | Что значит |
| --- | --- | --- |
| `CI — gate` | `.github/workflows/ci.yml`, джоб `gate` | Сводный джоб. Ждёт все остальные джобы `ci.yml`: `scope`, lint, format, typecheck, три шарда vitest и `test — merge + coverage ratchet`, `test — @velo/ui`, build с бюджетом бандла, `e2e — Playwright smoke`, `e2e-stack` (sweep на настоящем бэке), `e2e-a11y` (axe-core на настоящем бэке, ячейки gold и goodo), матрицу редакций, `image`, `generated.ts drift`. Зелёный, если `scope` прошёл, а каждый остальной джоб прошёл или пропущен по размеру PR. |
| `bundle budget guard` | `.github/workflows/bundle-budget.yml` | Правило меток бюджета бандла: поднятый бюджет требует метку `bundle-growth`, поднятый потолок — `bundle-ceiling`. Сам размер проверяет build внутри гейта. |
| `visual — verdict` | `.github/workflows/visual.yml`, джоб `visual-verdict` | Вид на gold и goodo: красный при расхождении вида ключевых экранов (`docs/agents/e2e.md`) без метки `visual-change` (FE-234). Запускается всегда, без `paths`-фильтра. |
| `commit subjects` | `.github/workflows/commit-msg.yml`, джоб `subjects` | Тема каждого коммита PR: `KEY-N: …` или `… (owner ГГГГ-ММ-ДД)` (`scripts/check-commit-msg.sh`, FE-226). По теме Linear двигает задачу после мержа. PR ботов и PR ствол → ствол джоб пропускает через `if:`, это засчитывается как успех. |
| `pridem check -- the repository as the deploy machine reads it` | `.github/workflows/primer-check.yml`, джоб `check` | Репозиторий глазами деплой-машины её собственными функциями (`pridem check`, версия -- пин в workflow). Красный -- бокс откажет этому коммиту. Обязательна с BE-239. |
| `backend -- pytest (full suite, backend image)` | `.github/workflows/backend-tests.yml`, джоб `pytest` | Полная сьюта бэка в образе стадии `test`. На PR джоб сам решает, нужна ли сьюта: дифф PR против списка входов сьюты в первом шаге; нет ни одного файла из списка -- шаги пропущены, джоб зелёный, причина в summary. На push в `deploy-machine` сьюта идёт всегда. Обязательна с BE-239: на prod и preview машина тесты продукта не гоняет, доказательство -- этот статус. |

Все проверки отвечают на любом PR в `deploy-machine`:

- у `ci.yml`, `bundle-budget.yml`, `visual.yml`, `commit-msg.yml`, `primer-check.yml` и `backend-tests.yml` нет фильтра путей. Все шесть запускаются на `opened`, `synchronize` и `reopened`; `bundle-budget.yml` и `visual.yml` слушают ещё `labeled` и `unlabeled`. `backend-tests.yml` решает, гонять ли сьюту, внутри джоба (BE-239);
- у каждой обязательной проверки одно статичное имя, без матрицы. Гейт объявлен с `if: always()`: он запускается после успеха, падения, пропуска и отмены остальных джобов;
- пропуск по размеру PR (только `docs/**` или только `backend/**`) гейт засчитывает как пройденный. Падение выше по цепочке всегда видно как падение: `test` → `test-report`, `matrix-plan` / `matrix` → `matrix-gate`, `scope` проверяется отдельно.

Это держит тест `.github/scripts/ruleset-checks.test.mjs` (джоб `scope`): для каждой проверки из [`deploy-machine-ruleset-gate.json`](deploy-machine-ruleset-gate.json) он ищет ровно один джоб с таким именем и проверяет, что тот ответит на любом PR. Что именно роняет тест, перечислено в его шапке.

**Проверено на настоящих PR.** 27.11, PR #234 (BE-259, BE-260; только `backend/**`, 3 файла): `CI — gate`, `bundle budget guard`, `visual — verdict`, `commit subjects` — `pass`; фронтовые джобы `ci.yml` — `skipping`; в «Expected» ничего нет. 20.11 (#162): только бэк (#165), только docs (#166), красный формат (#167, гейт красный `not green: lint, format`).

### Почему не отдельные джобы

Пропущенный джоб иногда отчитывается не под тем именем, под которым он проходит:

- reusable workflow: запущенный sweep — это джобы `e2e-stack / e2e-stack — <проект> (<скин>) on a real backend` (с FE-240 — по джобу на проект и скин, например `e2e-stack / e2e-stack — sweep (synthetic) on a real backend`), пропущенный — просто `e2e-stack` (видно на PR #160, только docs);
- матрицы: `matrix — ${{ matrix.cell }}` и `test — vitest shard ${{ matrix.shard }}/3` в пропущенном виде, `matrix — golden/ai` в запущенном;
- у `visual — base vs head (<скин>)` имя с выражением и скином, поэтому обязательным его делать нельзя; вместо него обязателен `visual — verdict` (FE-234, ниже).

Если сделать обязательным «запущенное» имя, PR, который этот джоб пропускает, навсегда повиснет в «Expected». Гейт этой ловушки избегает: у него одно имя, и он запускается всегда. Ещё одна причина: переименование или новый джоб не требуют правки ruleset. Новый джоб нужно добавить в `needs` гейта, иначе упадёт `.github/scripts/ci-gate.test.mjs` в джобе `scope`.

### Обязательный статус «visual — verdict» (FE-234)

Решение владельца 24.11: расхождение вида на gold или goodo краснит CI. Статус `visual — verdict` (workflow `Visual`, `.github/workflows/visual.yml`) запускается на каждом PR в `deploy-machine`, под одним именем; красный он при расхождении вида без метки `visual-change`. В `required_status_checks` пишется контекст `visual — verdict` (в [`deploy-machine-ruleset-gate.json`](deploy-machine-ruleset-gate.json) строка уже есть); GitHub начнёт его требовать с ruleset B.

### Что не обязательно и почему

- `visual — base vs head (<скин>)`: имя нестабильно (см. выше); обязателен только `visual — verdict`.

### Выпуск читает этот же список (BE-239)

Кнопка `release` (`.github/workflows/release.yml`) делает тег `vX.Y.Z`, только когда зелёны все проверки из [`deploy-machine-ruleset-gate.json`](deploy-machine-ruleset-gate.json) -- один список на ruleset и выпуск. Проверку, чей workflow слушает push в `deploy-machine` (`CI — gate`, `pridem check -- …`, сьюта бэка), выпуск требует зелёной на самом коммите; проверку, которая идёт только на PR (`bundle budget guard`, `visual — verdict`, `commit subjects`), -- на голове PR, влитого этим коммитом. Коммит прямого пуша (один родитель; BE-285, решение владельца 02.12: бэк -- прямым пушем, веток и PR не будет) PR-проверок не просит: зелёными должны быть проверки пуша, а темы коммитов ствола с прошлого тега выпуск проверяет сам тем же `scripts/check-commit-msg.sh --ci`, что и `commit subjects` (коммиты машины, `@pridem.invalid`, не судятся -- как PR бота). Какая из двух, `.github/scripts/release-gate.mjs` читает из workflow, а не из своего списка. Новая обязательная проверка попадает в выпуск строкой в этом JSON.

## Ruleset

Два ruleset, потому что обход (`bypass_actors`) задаётся на весь ruleset, а не на отдельное правило. Запреты на удаление и force-push не обходит никто. Обход для PR и проверок есть только там, где он нужен.

**A. Ветка** — [`deploy-machine-ruleset-branch.json`](deploy-machine-ruleset-branch.json), **включён 07.12**, обходов нет:

- `deletion` — ветку нельзя удалить;
- `non_fast_forward` — нельзя сделать force-push.

Ни админ, ни ключ записи машины этого не обходят. Если в аварии нужно переписать историю, админ временно выключает ruleset A (команда ниже).

**B. Мерж** — [`deploy-machine-ruleset-gate.json`](deploy-machine-ruleset-gate.json), **не включён**:

- `pull_request` — изменения идут через PR, одобрение не требуется (`required_approving_review_count: 0`), разрешён только merge-коммит (`allowed_merge_methods: ["merge"]`, как сейчас). Squash и rebase в кнопке мержа пропадут.
- `required_status_checks` — `CI — gate`, `bundle budget guard`, `visual — verdict` (FE-234), `commit subjects` (FE-226), `pridem check -- the repository as the deploy machine reads it` и `backend -- pytest (full suite, backend image)` (BE-239) от GitHub Actions (`integration_id: 15368`: проверку с тем же именем от другого приложения GitHub не засчитает). `strict_required_status_checks_policy: false` — ветке PR не обязательно быть на вершине `deploy-machine`. Оркестратор и так делает update-branch перед мержем, а строгий режим выстраивал бы все мержи в очередь.
- `bypass_actors`:
  - роль Repository admin (`RepositoryRole` 5) и владельцы организации (`OrganizationAdmin`) в режиме `pull_request`. Они могут влить PR с красной проверкой, явно отметив обход в кнопке мержа (это пишется в журнал), но напрямую пушить не могут;
  - deploy key (`DeployKey`, `always`). Машина на сервере роли test при расхождении типов коммитит `generated.ts` от имени `velo-types` (`primer.yaml`, `types.commit_as`) поверх выкаченного коммита и обычным push отправляет его в ветку сервера ключом записи (`pridem/steps/types.py`, DM-63). Без этого исключения push отклонится, и шаг `types` останется несделанным (`incomplete`).

**Остаточный риск обхода через deploy key.** Обход действует для любого deploy key с правом записи, а не только для коммитов `velo-types`. Машина пушит один коммит с одним путём (`types.out`), без `--force`; что ещё может пройти этим ключом мимо гейта, решает машина, а не этот ruleset. Force-push и удаление ключ сделать не может: они в ruleset A. Чтобы закрыть риск совсем, машина должна отправлять `generated.ts` через PR, а не push -- это вопрос к Праймеру, не к этому ruleset.

### Что исправить в B до включения

Файл написан до двух изменений. Включать его в нынешнем виде нельзя.

1. **Бэк пушит напрямую** (BE-285, раздел ниже). Роль admin в файле обходит B только через PR, поэтому прямой пуш Zodd будет отклонён. Zodd нужен обход в режиме `always`.
2. **`sstark21` — админ.** Обход роли admin (`RepositoryRole` 5) достаётся и агентам фронта. В режиме `pull_request` они могут влить красный PR (`gh pr merge --admin`), в режиме `always` — ещё и пушить напрямую. Поэтому обход бэка нельзя выдавать роли.

Предложение, не применено и на репозитории не проверено: вместо записи `RepositoryRole` добавить участника `User`, это `inzoddwetrust`:

```json
{ "actor_id": 26777248, "actor_type": "User", "bypass_mode": "always" }
```

Тип `User` есть в REST API rulesets. `OrganizationAdmin` в режиме `pull_request` остаётся аварийным выходом (`VeloApp2026`), `DeployKey` не меняется. Тогда `sstark21` в исключения не входит.

**Предел любого ruleset.** Админ может его выключить (`PUT … enforcement=disabled`). Для агентов под `sstark21` ruleset защищает от ошибки, а не от намерения.

## Прямые пуши бэка

**Решение владельца 02.12 (BE-285): бэк — прямым пушем, веток и PR для бэка не будет.** Выпуск (`release`) принимает такой коммит (раздел про выпуск выше).

Следствие: CI на прямом пуше идёт уже после факта. Если бэк ломает API, поломка доходит до ветки. Дальше sweep краснеет на каждом фронтовом PR, пока бэк не починит.

Сравнение вариантов, сделанное до решения, — в истории git этого файла.

## Команды для админа

**Любой ruleset создают, меняют и выключают только по прямому слову владельца.** Агент не выполняет эти команды сам, хотя права админа это позволяют.

Выполняются из корня репозитория под учёткой админа (`gh auth status`).

Ruleset A уже включён. Команда нужна, только если его удалили:

```sh
gh api --method POST repos/VELO2026-app/velo/rulesets --input docs/ci/deploy-machine-ruleset-branch.json
```

Команды для ruleset B здесь нет: [`deploy-machine-ruleset-gate.json`](deploy-machine-ruleset-gate.json) в нынешнем виде не применяют (раздел «Что исправить в B до включения»). Команда появится вместе с исправленным файлом, после решения владельца и согласования с Zodd.

Проверить, что применилось:

```sh
gh api repos/VELO2026-app/velo/rulesets --jq '.[] | "\(.id) \(.name) \(.enforcement)"'
gh api repos/VELO2026-app/velo/rules/branches/deploy-machine --jq '.[].type'
# сейчас: deletion, non_fast_forward
# после B добавятся: pull_request, required_status_checks
```

Отключить ruleset в аварии, не удаляя (`<ID>` — A или B):

```sh
gh api --method PUT repos/VELO2026-app/velo/rulesets/<ID> -f enforcement=disabled
```

## Проверка после применения

**A, 07.12.** Проверено по API: на ветке действуют `deletion` и `non_fast_forward`, у ruleset нет `bypass_actors`. Force-push на настоящей ветке не пробовали.

**B, когда включат** (при составе обхода из предложения выше):

1. Черновой PR из ветки фронта с намеренно красным джобом (например, сломать формат одного файла). В кнопке мержа — «Required statuses must pass». `gh pr merge` от `sstark21` должен отказать, с `--admin` тоже. Закрыть PR, удалить ветку.
2. PR только с `docs/**`: `CI — gate`, `bundle budget guard`, `visual — verdict`, `commit subjects` и `pridem check -- …` зелёные за минуту; `backend -- pytest …` зелёный без сьюты (в summary: «not run»); мерж доступен.
3. Прямой `git push` в `deploy-machine` от `sstark21` отклоняется, от `inzoddwetrust` проходит.

## Что действует в работе

- Стопки PR: CI не запускается на PR в ветку, отличную от `test` и `deploy-machine`. После смены базы на `deploy-machine` нужен новый пуш или update-branch, иначе гейт так и не появится. Скрипт стопки у оркестратора уже делает update-branch.
- Мерж-гейт оркестратора настраивается вне репозитория. На 07.12 он требует по имени четыре статуса (`CI — gate`, `visual — verdict`, `bundle budget guard`, `commit subjects`) и не вливает PR с любой другой красной или незавершённой проверкой. Если `pridem check -- …` или сьюта бэка вовсе не отчитались, он этого не замечает.
- `e2e-stack` не информационный: он внутри `CI — gate`.
- `visual — base vs head (<скин>)` информационные: решает `visual — verdict`.
- Красный экран в sweep отправляется в карантин только с задачей (`docs/testing.md`, правило 22).
