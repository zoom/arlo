// Example record for an interview. Invented; no real person.
export default {
  tab: 'Candidate',
  title: 'Maya Okafor',
  facts: ['Senior Backend Engineer', 'Second interview', 'Technical round'],
  blocks: [
    {
      key: 'resume', heading: 'Résumé', kind: 'rows', rows: [
        { label: 'Now', value: 'Staff engineer at Lumen Freight, 4 years' },
        { label: 'Before', value: 'Backend engineer at Harbor Pay, 3 years' },
        { label: 'Education', value: 'BSc Computer Science' },
      ],
    },
    {
      key: 'earlier', heading: 'Earlier interviews', kind: 'rows', rows: [
        { label: 'Dec 8', value: 'Hiring manager: strong on system design, less on data pipelines' },
        { label: 'Dec 3', value: 'Recruiter: clear communicator, wants to lead a team' },
      ],
    },
    { key: 'ask', heading: 'Ask about', kind: 'lines', lines: ['A migration they led, and what went wrong', 'Being on call', 'Work with event streams'] },
    { key: 'scorecard', heading: 'Scorecard', kind: 'lines', lines: ['System design', 'Code quality', 'Working with others', 'Ownership'] },
  ],
};
