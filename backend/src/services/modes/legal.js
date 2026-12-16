module.exports = {
  id: 'legal',
  label: 'Legal meeting',
  notice: 'A draft and reminders from the conversation. Not a legal record or advice.',
  sections: [
    { key: 'summary', heading: 'Summary', kind: 'text', ask: 'Two or three sentences on the matter, who took part, and what the meeting covered.' },
    { key: 'facts', heading: 'Statements of fact', kind: 'list', ask: 'What someone stated as fact, with their name and any date or amount they gave.' },
    { key: 'documents', heading: 'Terms and documents named', kind: 'list', ask: 'Each document, exhibit, clause or defined term that was referred to, as it was named.' },
    { key: 'openQuestions', heading: 'Open questions', kind: 'list', ask: 'What was asked and not answered, or left to be checked.' },
    { key: 'actionItems', heading: 'Action items', kind: 'list', ask: 'What someone is to do, with their name when one was said.' },
  ],
};
