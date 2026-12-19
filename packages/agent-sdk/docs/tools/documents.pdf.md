# Создание PDF

Добавьте `documents.pdf` в `capabilities`. Выбирайте PDF для фиксированной вёрстки. Оформление задаётся при каждом вызове. Готовый шаблон не нужен. Если документ будут редактировать, используйте `documents.docx`.

## Вход

`ctx.documents.pdf(input)` принимает строку Markdown или объект `DocumentSpec` из `@office/agent-sdk`. Только `content` обязателен для объекта. В форме проверки используйте JSON, имена вложений должны совпадать с переданными файлами.

| Параметр | Что передать |
|---|---|
| content | Markdown или массив блоков. Для точного контроля используйте массив |
| style.pageSize | `A4` по умолчанию, также `A5` или `LETTER` |
| style.orientation | `portrait` по умолчанию или `landscape` |
| style.margins | Слева, сверху, справа, снизу в пунктах. У объекта по умолчанию `[50,55,50,55]` |
| style | `font` (Roboto), `fontSize` (11), `textColor`, `accentColor`, `bold`, `align`. Цвета задавайте как #RRGGBB |
| fonts | Объект вида `{ "Inter": "Inter.ttf" }`. Укажите то же семейство в font. Допустимы TTF и OTF |
| header, footer | `header.text`, `header.logo` с именем картинки, `footer.text` и `footer.pageNumbers` |
| toc | true добавляет список заголовков в начало. По умолчанию выключено |

Виды блоков по полю `type`. Текстовые стили переопределяются в блоке через `font`, `fontSize`, `bold`, `color` и `align` (left, center, right).

- `heading` и `text` требуют `text`. Для заголовка доступен `level`.
- `list` получает `items: string[]`, для нумерации укажите `ordered: true`.
- `table` получает матрицу `data` из строк, чисел и ячеек `{text, colSpan?, rowSpan?}`. Первая строка — заголовок. Доступны `headerColor` и `striped`.
- `image` получает `file` и необязательную `width` до 460 пунктов. Высота определяется пропорционально.
- `chart` поддерживает `bar` и `line` с `data.labels` и `data.series`, а также `pie` с `data.labels` и `data.values`. Задайте палитру через `colors`. Цвета указывайте в шестнадцатеричном формате.

## Результат

Возвращается `Promise<Buffer>`. Сохраните байты через `ctx.files.write` и верните полученное имя в поле результата с `format: "file"`. В JSON передавайте имя файла, без бинарного содержимого.

## Примеры

Сформировать отчёт из строки Markdown.

```ts
const data = await ctx.documents.pdf('# Сводка\n\nПолучено 8 заказов.')
return ctx.files.write('summary.pdf', data)
```

Собрать отчёт с логотипом, объединёнными ячейками, диаграммой и нумерацией страниц. В прогоне требуется файл label.png.

```ts
const data = await ctx.documents.pdf({
  style: {
    pageSize: 'A4', orientation: 'landscape', margins: [42, 64, 42, 48],
    fontSize: 11, accentColor: '#14665A', textColor: '#192925'
  },
  header: { text: 'Библиотека', logo: 'label.png' },
  footer: { pageNumbers: true, text: 'Итоги квартала' },
  content: [
    { type: 'heading', text: 'Новые книги', level: 1 },
    { type: 'table', striped: true, data: [
      [{ text: 'Поступления', colSpan: 2 }],
      ['Январь', 12], ['Февраль', 17]
    ] },
    { type: 'chart', chart: 'bar', colors: ['#14665A'], data: {
      labels: ['Январь', 'Февраль'], series: [{ name: 'Книги', values: [12, 17] }]
    } }
  ]
})
return ctx.files.write('books.pdf', data)
```

## Ошибки и ограничения

Проверьте наличие файлов, поддержку символов выбранным шрифтом, число колонок после объединений и равные длины рядов диаграммы. Для графика используйте до 12 меток. На круговой диаграмме нужны неотрицательные значения и ненулевая сумма. Предел декодирования изображения — 40 млн пикселей. Оставляйте место под колонтитулы. Рендер локальный, без списаний за модель.

## Совместное использование

Можно передавать в таблицы проверенные значения `compute`. Для PDF и DOCX с общим оформлением создайте один объект типа `DocumentSpec` и вызовите оба метода. Проверяйте переносы отдельно для каждого формата.

## Как проверить

В `createTestContext({inputFiles})` передайте тестовый PNG. Прочитайте итог через `ctx.files.read`, проверьте начало %PDF и контрольный текст через `ctx.files.readText`. Попробуйте отсутствующий логотип и таблицу с некорректным объединением. Для проверки внешнего вида просмотрите страницы PDF.
