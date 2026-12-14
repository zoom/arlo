// Example record for a sales call. Invented; no real company.
export default {
  tab: 'Account',
  title: 'Acme Corporation',
  facts: ['$450,000', 'Negotiation', 'Closing this month'],
  blocks: [
    {
      key: 'deal', heading: 'Deal', kind: 'rows', rows: [
        { label: 'Value', value: '$450,000' },
        { label: 'Stage', value: 'Negotiation' },
        { label: 'Likelihood', value: '75%' },
        { label: 'Next step', value: 'Contract review' },
      ],
    },
    {
      key: 'people', heading: 'People', kind: 'rows', rows: [
        { label: 'Dana Whitfield', value: 'VP Operations, the buyer' },
        { label: 'Luis Ortega', value: 'IT Director, technical review' },
        { label: 'Priya Nair', value: 'Procurement' },
      ],
    },
    {
      key: 'calls', heading: 'Past calls', kind: 'rows', rows: [
        { label: 'Dec 2', value: 'Discovery: exports take too long at month end' },
        { label: 'Nov 18', value: 'Demo: asked about single sign-on' },
        { label: 'Nov 4', value: 'First call' },
      ],
    },
    { key: 'open', heading: 'Open items', kind: 'lines', lines: ['Security questionnaire not returned', 'Comparing with Northwind Suite', 'Wants a three-year price'] },
  ],
};
