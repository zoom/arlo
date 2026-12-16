module.exports = {
  id: 'sales',
  label: 'Sales call',
  notice: null,
  sections: [
    { key: 'summary', heading: 'Summary', kind: 'text', ask: 'Two or three sentences on who the customer is, what the call is about and where it stands.' },
    { key: 'needs', heading: 'What they need', kind: 'list', ask: 'Each need, problem or goal the customer named, one short sentence each.' },
    { key: 'buying', heading: 'Budget, authority and timing', kind: 'list', ask: 'What was said about budget, who decides, and by when they want it. Only what was said.' },
    { key: 'competitors', heading: 'Competitors named', kind: 'list', ask: 'Each competitor or alternative that was named, with what was said about it.' },
    { key: 'commitments', heading: 'Commitments made', kind: 'list', ask: 'What either side promised to do, with the name of who promised it.' },
    { key: 'nextSteps', heading: 'Next steps', kind: 'list', ask: 'What happens next and when, as agreed on the call.' },
  ],
};
