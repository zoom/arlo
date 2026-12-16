module.exports = {
  id: 'support',
  label: 'Support call',
  notice: null,
  sections: [
    { key: 'summary', heading: 'Summary', kind: 'text', ask: 'Two or three sentences on who called, about what, and where the case stands.' },
    { key: 'issue', heading: 'Issue', kind: 'list', ask: 'What the customer says is wrong: what happens, since when, and what it stops them from doing.' },
    { key: 'tried', heading: 'What was tried', kind: 'list', ask: 'Each step taken on the call or before it, with what it led to.' },
    { key: 'resolution', heading: 'Resolution', kind: 'list', ask: 'What fixed it, or what was agreed if it is not fixed.' },
    { key: 'followUp', heading: 'Follow-up', kind: 'list', ask: 'What either side will do after the call, with the name of who does it.' },
  ],
};
