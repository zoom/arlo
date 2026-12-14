import React from 'react';
import { RECORD_NOTICE } from '../../modes/records';

/**
 * The example record of the meeting's kind (a patient, an account, a matter,
 * a candidate, a customer), on the owner's notes screen in demo mode: what an
 * app built on Arlo could show beside the call from its own systems. Reads
 * the record's shape (modes/records/index.js) and nothing else; every value
 * is rendered as text. Always under the line that says it is an example.
 */
function Block({ block }) {
  return (
    <section className="arlo-record-block">
      <h3 className="arlo-notes-heading">{block.heading}</h3>
      {block.kind === 'rows' ? (
        <dl className="arlo-record-rows">
          {block.rows.map((row) => (
            <div key={row.label} className="arlo-record-row">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <ul className={block.kind === 'alerts' ? 'arlo-record-alerts' : 'arlo-record-lines'}>
          {block.lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
    </section>
  );
}

export default function ModeRecord({ record }) {
  if (!record) return null;
  return (
    <article className="arlo-record" aria-label={record.tab}>
      <header className="arlo-record-header">
        <h2 className="arlo-record-title">{record.title}</h2>
        <p className="arlo-record-facts">{record.facts.join(' · ')}</p>
        <p className="arlo-record-notice">{RECORD_NOTICE}</p>
      </header>
      {record.blocks.map((block) => <Block key={block.key} block={block} />)}
    </article>
  );
}
