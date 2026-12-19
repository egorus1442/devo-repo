import { Prose } from '@office/office-ui';
import { Fragment, type ReactNode, useMemo } from 'react';
import { diagramFromCode } from '../src/report/diagrams';
import { inlineText, isHttpUrl, parseMarkdown, type MdBlock, type MdInline, type MdList } from '../src/report/markdown';

function Inline({ nodes }: { nodes: MdInline[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.type) {
          case 'text':
            return <Fragment key={i}>{n.text}</Fragment>;
          case 'code':
            return <code key={i}>{n.text}</code>;
          case 'strong':
            return (
              <strong key={i}>
                <Inline nodes={n.children} />
              </strong>
            );
          case 'em':
            return (
              <em key={i}>
                <Inline nodes={n.children} />
              </em>
            );
          case 'link':
            return isHttpUrl(n.href) ? (
              <a key={i} href={n.href} target="_blank" rel="noreferrer">
                <Inline nodes={n.children} />
              </a>
            ) : (
              <Inline key={i} nodes={n.children} />
            );
        }
      })}
    </>
  );
}

function List({ list }: { list: MdList }) {
  const items = list.items.map((item, i) => (
    <li key={i}>
      <Inline nodes={item.content} />
      {item.children && <List list={item.children} />}
    </li>
  ));
  return list.ordered ? <ol start={list.start}>{items}</ol> : <ul>{items}</ul>;
}

function Diagram({ lang, code }: { lang: string; code: string }) {
  const d = useMemo(() => diagramFromCode(lang, code), [lang, code]);
  if (!d) return null;
  return (
    <figure className="office-prose-figure">
      {d.title && <figcaption>{d.title}</figcaption>}
      {/* SVG собран кодом из проверенной спецификации, все подписи экранированы. */}
      <div className="office-prose-figure-body" style={{ maxWidth: d.width }} dangerouslySetInnerHTML={{ __html: d.svg }} />
    </figure>
  );
}

function Block({ block, index, inQuote }: { block: MdBlock; index: number; inQuote?: boolean }): ReactNode {
  switch (block.type) {
    case 'heading': {
      const content = <Inline nodes={block.content} />;
      const appendix = block.level === 2 && /^источники$/i.test(inlineText(block.content).trim());
      if (block.level === 2) return <h2 className={appendix ? 'office-prose-appendix' : undefined}>{content}</h2>;
      if (block.level === 3) return <h3>{content}</h3>;
      return <h4>{content}</h4>;
    }
    case 'paragraph':
      return (
        <p>
          <Inline nodes={block.content} />
        </p>
      );
    case 'list':
      return <List list={block} />;
    case 'table':
      return (
        <div className="office-prose-table">
          <table>
            <thead>
              <tr>
                {block.header.map((h, i) => (
                  <th key={i} style={{ textAlign: block.align[i] }}>
                    <Inline nodes={h} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} style={{ textAlign: block.align[c] }}>
                      <Inline nodes={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'quote':
      return inQuote ? (
        <>{block.children.map((b, i) => <Block key={i} block={b} index={i} inQuote />)}</>
      ) : (
        <aside className={index <= 1 ? 'office-prose-lead' : 'office-prose-callout'}>
          {block.children.map((b, i) => (
            <Block key={i} block={b} index={i} inQuote />
          ))}
        </aside>
      );
    case 'code':
      return block.lang === 'chart' || block.lang === 'flow' ? (
        <Diagram lang={block.lang} code={block.text} />
      ) : (
        <pre>
          <code>{block.text}</code>
        </pre>
      );
    case 'hr':
      return <hr />;
  }
}

/** Отчёт в Markdown: заголовок, выделенный короткий ответ, разделы, таблицы, диаграммы и список источников. */
export function Markdown({ source, titleOverride }: { source: string; titleOverride?: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  const titleIdx = blocks.findIndex((b) => b.type === 'heading' && b.level === 1);
  const title = titleIdx >= 0 ? blocks[titleIdx] : null;
  const body = blocks.filter((_, i) => i !== titleIdx);
  return (
    <Prose>
      {title?.type === 'heading' && (
        <h1>
          {titleOverride ?? <Inline nodes={title.content} />}
        </h1>
      )}
      {body.map((block, i) => (
        <Block key={i} block={block} index={i} />
      ))}
    </Prose>
  );
}
