module.exports = {
  id: 'interviewing',
  label: 'Interview',
  notice: null,
  sections: [
    { key: 'summary', heading: 'Summary', kind: 'text', ask: 'Two or three sentences on the role, the candidate\'s background as they told it, and how far the interview got.' },
    { key: 'answers', heading: 'What the candidate said, by topic', kind: 'list', ask: 'One line per topic covered: the topic, then what the candidate said about it.' },
    { key: 'strengths', heading: 'Strengths', kind: 'list', ask: 'What the candidate showed with a concrete example. Only what the answers support.' },
    { key: 'concerns', heading: 'Concerns', kind: 'list', ask: 'Where an answer was missing, vague or did not fit the question. Only what the answers support.' },
    { key: 'followUps', heading: 'Questions to follow up', kind: 'list', ask: 'What was left open: questions not asked yet, and the candidate\'s own questions that were not answered.' },
  ],
};
