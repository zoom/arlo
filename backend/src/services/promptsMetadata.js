/**
 * AI Prompts Metadata
 *
 * This file contains metadata about the AI prompts used in Arlo.
 * Used by the "Show AI Prompts" developer feature to help developers
 * understand how each AI feature works.
 */

const { CLASSIC_PROMPTS } = require('./classicPrompts');

const promptsMetadata = {
  summary: {
    name: 'Meeting Summary',
    description: 'Generates a structured summary of the meeting transcript',
    feature: 'Arlo Assist / Summary',
    systemPrompt: CLASSIC_PROMPTS.summary,
    userPromptTemplate: 'Please summarize this meeting transcript from "{meetingTitle}":\n\n{transcript}',
    outputFormat: 'JSON with overview, keyPoints, decisions, nextSteps arrays',
  },

  actionItems: {
    name: 'Action Items',
    description: 'Extracts specific, actionable tasks from the transcript',
    feature: 'Arlo Assist / Action Items',
    systemPrompt: `You are an expert at identifying action items from meeting transcripts.
Extract specific, actionable tasks that were mentioned or assigned during the meeting.
For each action item, identify who it was assigned to if mentioned.

Format your response as a JSON array:
[
  {"task": "description of task", "owner": "person name or null", "priority": "high|medium|low"},
  ...
]
Only output valid JSON array, no markdown or explanation.`,
    userPromptTemplate: 'Extract all action items from this meeting transcript:\n\n{transcript}',
    outputFormat: 'JSON array with task, owner, and priority fields',
  },

  chat: {
    name: 'Chat with Transcript',
    description: 'Answers questions about the meeting based on the transcript',
    feature: 'Arlo Assist / Chat',
    systemPrompt: CLASSIC_PROMPTS.chat,
    userPromptTemplate: 'Meeting: "{meetingTitle}"\n\nTranscript:\n{transcript}\n\nQuestion: {question}',
    outputFormat: 'Plain text response',
  },

  suggestions: {
    name: 'Real-time Suggestions',
    description: 'Generates actionable suggestions based on recent conversation',
    feature: 'In-Meeting / Suggestions',
    systemPrompt: CLASSIC_PROMPTS.suggestions,
    userPromptTemplate: 'Recent transcript:\n\n{recentTranscript}',
    outputFormat: 'JSON array with type and text fields',
  },

  title: {
    name: 'Meeting Title',
    description: 'Generates a descriptive title based on meeting content',
    feature: 'Meeting Detail / Title',
    systemPrompt: CLASSIC_PROMPTS.title,
    userPromptTemplate: 'Current title: "{currentTitle}"\n\nMeeting content:\n{content}\n\nGenerate a better, more descriptive title:',
    outputFormat: 'Plain text title (max 60 characters)',
  },

  soapNotes: {
    name: 'SOAP Notes',
    description: 'Extracts clinical documentation in SOAP format for healthcare',
    feature: 'Healthcare Vertical / SOAP Notes',
    systemPrompt: CLASSIC_PROMPTS.soapNotes,
    userPromptTemplate: 'Extract SOAP notes from this clinical encounter transcript:\n\n{transcript}',
    outputFormat: 'JSON with subjective, objective, assessment, plan fields and confidence scores',
  },

  sentiment: {
    name: 'Sentiment Analysis',
    description: 'Analyzes customer emotional state in support calls',
    feature: 'Support Vertical / Sentiment Meter',
    systemPrompt: CLASSIC_PROMPTS.sentiment,
    userPromptTemplate: 'Analyze sentiment: "{text}"',
    outputFormat: 'JSON with sentiment, confidence, and reason fields',
  },

  keyMoment: {
    name: 'Key Moment Detection',
    description: 'Identifies significant moments worth highlighting',
    feature: 'In-Meeting / Key Moments',
    systemPrompt: CLASSIC_PROMPTS.keyMoment,
    userPromptTemplate: 'Is this a key moment? "{text}"',
    outputFormat: 'JSON with type, text, and confidence fields (or skip: true)',
  },
};

/**
 * Get all prompts metadata
 */
function getAllPrompts() {
  return promptsMetadata;
}

/**
 * Get metadata for a specific prompt
 * @param {string} promptId - The prompt identifier
 */
function getPrompt(promptId) {
  return promptsMetadata[promptId] || null;
}

/**
 * Get a list of all available prompts with basic info
 */
function getPromptsList() {
  return Object.entries(promptsMetadata).map(([id, data]) => ({
    id,
    name: data.name,
    description: data.description,
    feature: data.feature,
  }));
}

module.exports = {
  promptsMetadata,
  getAllPrompts,
  getPrompt,
  getPromptsList,
};
