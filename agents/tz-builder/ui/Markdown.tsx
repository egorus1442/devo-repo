import { Prose } from '@office/office-ui';
import { Fragment, useMemo } from 'react';
import { type MdInline, parseMarkdown } from './mdParse';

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
        }
      })}
    </>
  );
}

/** Markdown ТЗ в типографике `Prose` из UI-кита. */
export function Markdown({ source }: { source: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <Prose>
      {blocks.map((b, i) => {
        switch (b.type) {
          case 'heading': {
            const Tag = `h${Math.min(6, b.level)}` as 'h1';
            return (
              <Tag key={i}>
                <Inline nodes={b.content} />
              </Tag>
            );
          }
          case 'paragraph':
            return (
              <p key={i}>
                <Inline nodes={b.content} />
              </p>
            );
          case 'quote':
            return (
              <blockquote key={i}>
                <Inline nodes={b.content} />
              </blockquote>
            );
          case 'code':
            return (
              <pre key={i}>
                <code>{b.text}</code>
              </pre>
            );
          case 'rule':
            return <hr key={i} />;
          case 'list': {
            const items = b.items.map((it, j) => (
              <li key={j}>
                <Inline nodes={it} />
              </li>
            ));
            return b.ordered ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
          }
          case 'table':
            return (
              <div key={i} className="office-prose-table">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        <th key={j}>
                          <Inline nodes={c} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((c, j) => (
                          <td key={j}>
                            <Inline nodes={c} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </Prose>
  );
}
