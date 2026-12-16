// Example record for a support call. Invented; no real company.
export default {
  tab: 'Customer',
  title: 'DataFlow Inc',
  facts: ['Enterprise plan', 'Customer since 2023', 'Priority: high'],
  blocks: [
    {
      key: 'ticket', heading: 'Open ticket', kind: 'rows', rows: [
        { label: 'Issue', value: 'API integration failure' },
        { label: 'Opened', value: '45 minutes ago' },
        { label: 'Status', value: 'Escalated to engineering' },
      ],
    },
    {
      key: 'tickets', heading: 'Past tickets', kind: 'rows', rows: [
        { label: 'Nov 27', value: 'Webhook retries: resolved' },
        { label: 'Oct 9', value: 'Billing inquiry: resolved' },
        { label: 'Aug 21', value: 'Rate limit raised: resolved' },
      ],
    },
    { key: 'known', heading: 'Known issues', kind: 'alerts', lines: ['Delays on the EU API since this morning', 'Version 2 keys stop working on Jan 15'] },
    {
      key: 'account', heading: 'Account', kind: 'rows', rows: [
        { label: 'Contact', value: 'Amir Haddad, platform lead' },
        { label: 'Renewal', value: 'March' },
        { label: 'Satisfaction', value: '3.8 of 5' },
      ],
    },
  ],
};
