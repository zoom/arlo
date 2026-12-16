// Example record for a clinical visit. Invented; no real person.
export default {
  tab: 'Patient',
  title: 'Robert Martinez',
  facts: ['58 years old', 'MRN-78234', 'Follow-up visit'],
  blocks: [
    { key: 'alerts', heading: 'Alerts', kind: 'alerts', lines: ['Drug interaction flagged: lisinopril and ibuprofen', 'Allergy: penicillin (rash)'] },
    {
      key: 'medications', heading: 'Medications', kind: 'rows', rows: [
        { label: 'Lisinopril', value: '10 mg once a day' },
        { label: 'Metformin', value: '500 mg twice a day' },
        { label: 'Atorvastatin', value: '20 mg at night' },
      ],
    },
    {
      key: 'visits', heading: 'Past visits', kind: 'rows', rows: [
        { label: 'Oct 14', value: 'Follow-up: blood pressure 142/90, lisinopril started' },
        { label: 'Jul 8', value: 'Annual physical: A1C raised, diet plan agreed' },
        { label: 'Mar 3', value: 'Knee pain: ibuprofen as needed' },
      ],
    },
    {
      key: 'labs', heading: 'Recent labs', kind: 'rows', rows: [
        { label: 'A1C', value: '7.2% (Sep 30)' },
        { label: 'LDL cholesterol', value: '118 mg/dL (Sep 30)' },
        { label: 'eGFR', value: '82 (Sep 30)' },
      ],
    },
  ],
};
