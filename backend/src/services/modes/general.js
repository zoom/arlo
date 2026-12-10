module.exports = {
  id: 'general',
  label: 'General meeting',
  notice: null,
  sections: [
    { key: 'summary', heading: 'Summary', kind: 'text', ask: 'A short paragraph on what the meeting is about and where it stands.' },
    { key: 'decisions', heading: 'Decisions', kind: 'list', ask: 'What was decided, one short sentence each.' },
    { key: 'actionItems', heading: 'Action items', kind: 'list', ask: 'What someone is to do, with their name when one was said.' },
  ],
};
