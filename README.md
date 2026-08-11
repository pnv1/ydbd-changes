# ydbd command structure proposal

Интерактивное сравнение текущей и предлагаемой структуры команд `ydbd` для обсуждения RFC.

## Файлы

- `current-state.json` — текущее дерево команд из `ydbd -hh`.
- `proposed-state.json` — решения, открытые вопросы и этапы deprecation.
- `index.html`, `styles.css`, `app.js` — страница сравнения.

Целевое дерево вычисляется автоматически: не нужно поддерживать вторую полную копию дерева вручную.

## Как редактировать предложение

Изменения находятся в массиве `changes` файла `proposed-state.json`:

```json
{
  "path": "config validate",
  "action": "move",
  "targetPath": "admin config validate",
  "decision": "accepted",
  "replacement": "ydbd admin config validate",
  "reason": "Почему это изменение нужно"
}
```

Поддерживаемые действия:

- `move` — новый видимый путь, старый остаётся скрытым для совместимости;
- `hide` — скрыть одну команду;
- `hide-tree` — скрыть команду и всё её поддерево;
- `question` — оставить видимой и отметить как открытый вопрос.

`decision` принимает значения `accepted` и `open`.

## Локальный просмотр

Из-за загрузки JSON страницу нужно открывать через небольшой локальный сервер:

```bash
cd /Users/pnv1/GitHubRepos/pnv1/ydbd-changes
python3 -m http.server 8000
```

После этого открыть `http://localhost:8000`.

## GitHub Pages

Страница не требует сборки. Для публикации достаточно включить GitHub Pages для ветки `main`, каталог `/ (root)`.
