module.exports = {
  id: 'healthcare',
  label: 'Clinical visit',
  notice: 'A draft and reminders from the conversation. Not a clinical record or medical advice.',
  sections: [
    { key: 'summary', heading: 'Summary', kind: 'text', ask: 'Two or three sentences on why the patient came and what the visit covered.' },
    { key: 'subjective', heading: 'Subjective', kind: 'list', ask: 'What the patient reported: symptoms, how long, how severe, history, in the patient\'s terms.' },
    { key: 'objective', heading: 'Objective', kind: 'list', ask: 'What the clinician observed or measured and said aloud: findings, vital signs, test results.' },
    { key: 'assessment', heading: 'Assessment', kind: 'list', ask: 'What the clinician said the findings mean. Only what the clinician said; add no diagnosis.' },
    { key: 'plan', heading: 'Plan', kind: 'list', ask: 'What the clinician said will be done: treatment, medication, tests, referrals.' },
    { key: 'followUp', heading: 'Follow-up', kind: 'list', ask: 'What was agreed for after the visit: the next appointment, what the patient is to do or watch for.' },
  ],
};
