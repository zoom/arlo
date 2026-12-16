// Example record for a legal meeting. Invented; no real matter.
export default {
  tab: 'Matter',
  title: 'Thompson v. Nexus Technologies',
  facts: ['Case 2025-0342', 'Employment', 'Deposition'],
  blocks: [
    {
      key: 'parties', heading: 'Parties', kind: 'rows', rows: [
        { label: 'Plaintiff', value: 'Laura Thompson (our client)' },
        { label: 'Defendant', value: 'Nexus Technologies, Inc.' },
        { label: 'Opposing counsel', value: 'Hale & Brandt LLP' },
      ],
    },
    {
      key: 'dates', heading: 'Key dates', kind: 'rows', rows: [
        { label: 'Jan 9', value: 'Discovery closes' },
        { label: 'Jan 23', value: 'Deposition of the CFO' },
        { label: 'Mar 16', value: 'Trial' },
      ],
    },
    {
      key: 'proceedings', heading: 'Past proceedings', kind: 'rows', rows: [
        { label: 'Nov 20', value: 'Deposition of the HR director, 3 h 10 min' },
        { label: 'Oct 2', value: 'Client call: timeline of the dismissal' },
        { label: 'Sep 12', value: 'Complaint filed' },
      ],
    },
    { key: 'documents', heading: 'Documents', kind: 'lines', lines: ['Exhibit 4: termination letter, Aug 2', 'Exhibit 7: performance reviews, 2023 to 2025', 'Exhibit 11: emails between HR and the CFO'] },
  ],
};
