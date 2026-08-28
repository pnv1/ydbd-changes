# ydbd command structure proposal

Интерактивное сравнение текущей и предлагаемой структуры команд `ydbd` для обсуждения RFC.

[Открыть опубликованную страницу](https://pnv1.github.io/ydbd-changes/)

## Файлы

- `current-state.json` — текущее дерево команд из `ydbd -hh`.
- `proposed-state.json` — ближайшие практически выполнимые изменения.
- `target-state.json` — долгосрочное публичное дерево `ydbd`.
- `index.html`, `styles.css`, `app.js` — страница сравнения.

Оба правых дерева независимо вычисляются из `current-state.json`: не нужно поддерживать полные копии дерева и целевой режим не зависит от компромиссов ближайшего этапа.

## Как редактировать предложение

Изменения находятся в массивах `changes` файлов `proposed-state.json` и `target-state.json`:

```json
{
  "path": "config validate",
  "action": "move",
  "targetPath": "blobstorage config validate",
  "decision": "accepted",
  "replacement": "ydbd blobstorage config validate",
  "reason": "Почему это изменение нужно"
}
```

Поддерживаемые действия:

- `move` — новый видимый путь, старый остаётся скрытым для совместимости;
- `hide` — скрыть одну команду;
- `hide-tree` — скрыть команду и всё её поддерево;
- `remove` — удалить одну команду из предлагаемого публичного дерева;
- `remove-tree` — удалить команду и всё её поддерево;
- `deprecate` / `deprecate-tree` — пока оставить, но выделить как будущий deprecated;
- `note` — оставить без цветового статуса, но добавить комментарий;
- `question` — оставить видимой и отметить как открытый вопрос.

Объект `targetNodes` задаёт описание и aliases для новых синтетических контейнеров, например `blobstorage (bs)`.

`decision` принимает значения `accepted` и `open`.

## Локальный просмотр

Из-за загрузки JSON страницу нужно открывать через небольшой локальный сервер:

```bash
cd /Users/pnv1/GitHubRepos/pnv1/ydbd-changes
python3 -m http.server 8000
```

После этого открыть `http://localhost:8000`.

## GitHub Pages

Страница публикуется из ветки `main`, каталог `/ (root)`. После каждого push GitHub Pages автоматически обновляет сайт.
