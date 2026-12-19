# Постраничное распознавание

Добавьте `ocr` в `capabilities`. Вызывайте явно для сканов, фотографий или смешанных PDF. Каждая страница проходит через Fast независимо от текстового слоя. Для обычного текстового PDF дешевле `documents.read`. В RAG результат сам не попадает.

## Вход

`ctx.documents.ocr(name, options?)` принимает имя PDF, JPEG или PNG в текущем прогоне. Настройки панели применяются к пропущенным опциям. Ниже исходные значения установки.

| Поле | Допустимо | По умолчанию |
|---|---|---|
| dpi | 150, 200 или 300 для рендера PDF | 200 |
| concurrency | Целое 1–10, число параллельных страниц | 5 |
| retries | Целое 0–3, повторы страницы | 1 |
| format | `text`, `markdown` или `json` | `markdown` |
| tables | boolean, распознавать таблицы | true |
| cache | boolean, кеш страниц в процессе API | false |

## Результат

`text` — объединённая строка. В режиме json это сериализованный массив страниц. `pages` содержит записи `{page, text, error?}` по порядку, страницы нумеруются с единицы. `failedPages` содержит номера пропусков. `durationMs` — миллисекунды, `cost` — оценка в долларах или `null`. Наличие текста не гарантирует полный результат.

## Примеры

Остановить обработку, если часть страниц потеряна.

```ts
const scan = await ctx.documents.ocr('scan.pdf', { format: 'text' })
if (scan.failedPages.length) throw new Error('Пропуски на стр. ' + scan.failedPages.join(', '))
return scan.text
```

Сохранить только прочитанные страницы с номерами и отдельно вернуть список ошибок.

```ts
const scan = await ctx.documents.ocr('scan.pdf', {
  dpi: 200, concurrency: 3, retries: 1, format: 'markdown', tables: true
})
const pages = scan.pages.filter(p => !p.error && p.text.trim())
if (!pages.length) throw new Error('Не получено текста')
const body = pages.map(p => '## Страница ' + p.page + '\n\n' + p.text).join('\n\n')
const file = await ctx.files.write('scan.md', body)
return { file, failedPages: scan.failedPages, cost: scan.cost }
```

## Ошибки и ограничения

До 100 МиБ на файл. Для PDF на сервере нужен Poppler. При повреждении документа или недоступности сервиса возможна ошибка всего вызова. Ошибки отдельных страниц попадают в результат. Не повторяйте весь дорогой документ автоматически. Расход зависит от числа фактически обработанных страниц и повторов. Кеш живёт до 10 минут в рамках области запроса в текущем процессе.

## Совместное использование

Для цепочки OCR → расчёт → PDF добавьте также `compute` и `documents.pdf`. Пример для бланка с целыми значениями «Количество» и «Цена» в рублях. Перед расчётом проверьте распознанные поля.

```ts
const scan = await ctx.documents.ocr('scan.pdf', { format: 'text' })
if (scan.failedPages.length) throw new Error('Проверьте пропуски OCR')
const count = Number(/^Количество\s*[:=]\s*(\d+)\s*$/im.exec(scan.text)?.[1])
const price = Number(/^Цена\s*[:=]\s*(\d+)\s*$/im.exec(scan.text)?.[1])
if (![count, price, count * price].every(n => Number.isSafeInteger(n) && n > 0)) {
  throw new Error('Нужно уточнить значения в документе')
}
const { data } = await ctx.compute.calculate({
  task: 'Умножь count на price и верни total в рублях', parameters: { count, price }
})
if (data.total !== count * price) throw new Error('Итог не сходится')
const pdf = await ctx.documents.pdf('# Заказ\n\nИтого ' + data.total + ' руб.')
return ctx.files.write('order.pdf', pdf)
```

## Как проверить

В `createTestContext()` подмените `ctx.documents.ocr`. Верните две страницы в правильном порядке, затем ошибку на второй с `failedPages: [2]`. В последнем примере проверьте, что при пропуске расчёт и PDF не запускаются.
